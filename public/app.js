(() => {
  "use strict";

  // ------------------------------------------------------------------ State
  const state = {
    config: null,
    user: null,
    folders: [],
    tracks: [],
    playlists: [],
    favorites: [],
    recent: [],
    activePlaylist: null,
    view: "discover",
    activeFolderId: null,
    search: "",
    formatFilter: "all",
    sortBy: "name",
    queue: [],
    queueIndex: -1,
    currentTrack: null,
    shuffle: false,
    repeat: "off", // off | all | one
    isPlaying: false,
    sleepEndTime: 0,
    sleepTimerId: null,
    sleepTickId: null,
    lastSavedProgress: 0,
    gsiReady: false,
    pendingAction: null,
    admin: null,
    adminTab: "studio", // studio | uploads | alerts
    adminUploads: [],
    adminPendingCount: 0,
    adminDriveUploadReady: false,
    adminNotifications: [],
    adminUnreadCount: 0,
    adminStorage: null,
    myUploads: [],
    myQuota: null,
    liveStatus: { isLive: false, listeners: 0 },
    isListeningLive: false,
    broadcast: {
      active: false,
      streamId: "",
      mediaStream: null,
      recorder: null,
      audioCtx: null,
      analyser: null,
      seq: 0,
      chunksSent: 0,
      bytesSent: 0,
      muted: false,
      startedMs: 0,
      timerId: null,
      rafId: null,
      mimeType: "",
      uploadChain: Promise.resolve(),
    },
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const audio = $("audioEl");
  const viewRoot = $("viewRoot");

  // ------------------------------------------------------------------ Utils
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "—";
    const units = ["B", "KB", "MB", "GB"];
    let val = bytes;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val.toFixed(val >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
    return `${mins}:${String(rem).padStart(2, "0")}`;
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function toast(msg, type = "info") {
    const stack = $("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function getLocalProgress(trackId) {
    try {
      const map = JSON.parse(localStorage.getItem("baytuleman_progress") || "{}");
      return map[trackId] || null;
    } catch (_) {
      return null;
    }
  }

  function setLocalProgress(trackId, position, duration) {
    try {
      const map = JSON.parse(localStorage.getItem("baytuleman_progress") || "{}");
      map[trackId] = { position, duration, updatedAt: new Date().toISOString() };
      localStorage.setItem("baytuleman_progress", JSON.stringify(map));
    } catch (_) {}
  }

  // ------------------------------------------------------------------ Data Loaders
  async function loadConfig() {
    state.config = await api("/api/config");
  }

  async function loadAdminMe() {
    try {
      const data = await api("/api/admin/me");
      state.admin = data.isAdmin ? { username: data.username } : null;
      if (state.admin) {
        await Promise.all([loadAdminUploads(), loadAdminNotifications()]);
      } else {
        state.adminPendingCount = 0;
        state.adminUnreadCount = 0;
      }
    } catch (_) {
      state.admin = null;
    }
    updateAdminNavUI();
  }

  async function loadMyUploads() {
    if (!state.user) return;
    try {
      const data = await api("/api/uploads/me");
      state.myUploads = data.uploads || [];
      state.myQuota = data.quota || null;
    } catch (_) {}
  }

  async function loadAdminUploads() {
    if (!state.admin) return;
    try {
      const data = await api("/api/admin/uploads");
      state.adminUploads = data.uploads || [];
      state.adminPendingCount = data.pendingCount || 0;
      state.adminDriveUploadReady = !!data.driveUploadReady;
    } catch (_) {}
  }

  async function loadAdminNotifications() {
    if (!state.admin) return;
    try {
      const data = await api("/api/admin/notifications");
      state.adminNotifications = data.notifications || [];
      state.adminUnreadCount = data.unreadCount || 0;
      state.adminStorage = data.storage || null;
      if (typeof data.pendingUploads === "number") state.adminPendingCount = data.pendingUploads;
    } catch (_) {}
  }

  function updateAdminNavUI() {
    const lbl = $("navAdminLabel");
    const tag = $("navAdminTag");
    if (!lbl || !tag) return;
    if (state.admin) {
      lbl.textContent = "Admin Studio";
      const alertTotal = (state.adminUnreadCount || 0) + (state.adminPendingCount || 0);
      if (state.broadcast.active) {
        tag.textContent = "LIVE";
        tag.className = "nav-tag";
      } else if (state.adminStorage?.isLow) {
        tag.textContent = "LOW";
        tag.className = "nav-tag";
      } else if (alertTotal > 0) {
        tag.textContent = String(alertTotal);
        tag.className = "nav-tag";
      } else {
        tag.textContent = "ON";
        tag.className = "nav-tag ok";
      }
      tag.hidden = false;
    } else {
      lbl.textContent = "Admin Login";
      tag.hidden = true;
    }
  }

  async function loadLiveStatus() {
    try {
      const prev = state.liveStatus?.isLive;
      const st = await api("/api/live/status");
      state.liveStatus = st;
      updateLiveNavUI();
      if (state.view === "live") renderLiveView();
      if (state.view === "admin" && state.broadcast.active) updateStudioLiveCounters(st);
      if (prev !== st.isLive && state.view === "discover") renderDiscover();
      if (!st.isLive && state.isListeningLive) {
        state.isListeningLive = false;
        toast("The live broadcast has ended.", "info");
        audio.pause();
        audio.removeAttribute("src");
        updatePlayerUI();
      }
    } catch (_) {}
  }

  function updateLiveNavUI() {
    const isLive = !!state.liveStatus?.isLive;
    const dot = $("navLiveDot");
    const badge = $("navLiveBadge");
    if (dot) dot.classList.toggle("on", isLive);
    if (badge) badge.hidden = !isLive;
  }

  function listenLive() {
    const st = state.liveStatus;
    if (!st || !st.isLive) {
      toast("No live broadcast right now.", "info");
      return;
    }
    state.isListeningLive = true;
    state.currentTrack = null;
    audio.src = `/api/live/stream?t=${Date.now()}`;
    audio.play().catch(() => {
      toast("Tap Play to join the live stream.", "info");
    });
    $("playerTitle").textContent = `● LIVE — ${st.title || "Live Bayan"}`;
    $("playerSub").textContent = `${st.speaker || "Baytul-Eman"} · Live Audio`;
    $("npTitle").textContent = st.title || "Live Bayan";
    $("npFolder").textContent = `● LIVE · ${st.speaker || "Baytul-Eman"}`;
    $("npMeta").textContent = `${st.listeners || 0} listening live`;
    highlightPlayingRows();
    toast("Joined live broadcast!", "ok");
  }

  function updateStudioLiveCounters(st) {
    const lEl = $("studioListeners");
    const cEl = $("studioChunks");
    const bEl = $("studioBytes");
    if (lEl) lEl.textContent = String(st.listeners ?? 0);
    if (cEl) cEl.textContent = String(state.broadcast.chunksSent);
    if (bEl) bEl.textContent = formatBytes(state.broadcast.bytesSent);
  }

  function pickRecorderMime() {
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ];
    if (typeof MediaRecorder === "undefined") return "";
    for (const m of candidates) {
      if (MediaRecorder.isTypeSupported(m)) return m;
    }
    return "";
  }

  async function startLiveBroadcast() {
    const title = ($("studioTitleInput")?.value || "Live Bayan").trim();
    const speaker = ($("studioSpeakerInput")?.value || "Baytul-Eman").trim();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast("Live microphone streaming requires a modern browser (Chrome, Edge, Safari, Firefox).", "err");
      return;
    }
    let mediaStream;
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      toast("Microphone permission denied or unavailable. Please allow mic access.", "err");
      return;
    }

    const mimeType = pickRecorderMime();
    try {
      const started = await api("/api/admin/live/start", {
        method: "POST",
        body: JSON.stringify({ title, speaker, mimeType: mimeType || "audio/webm" }),
      });

      const b = state.broadcast;
      b.active = true;
      b.streamId = started.streamId;
      b.mediaStream = mediaStream;
      b.seq = 0;
      b.chunksSent = 0;
      b.bytesSent = 0;
      b.muted = false;
      b.startedMs = Date.now();
      b.mimeType = mimeType || "audio/webm";
      b.uploadChain = Promise.resolve();

      const recorder = mimeType
        ? new MediaRecorder(mediaStream, { mimeType, audioBitsPerSecond: 64000 })
        : new MediaRecorder(mediaStream);
      b.recorder = recorder;

      recorder.ondataavailable = (ev) => {
        if (!ev.data || ev.data.size === 0 || !b.active) return;
        const seq = b.seq++;
        const streamId = b.streamId;
        const blob = ev.data;
        b.uploadChain = b.uploadChain.then(async () => {
          if (!b.active || b.streamId !== streamId) return;
          try {
            const resp = await fetch("/api/admin/live/chunk", {
              method: "POST",
              credentials: "same-origin",
              headers: {
                "Content-Type": blob.type || b.mimeType,
                "X-Stream-Id": streamId,
                "X-Chunk-Seq": String(seq),
              },
              body: blob,
            });
            if (resp.ok) {
              const info = await resp.json();
              b.chunksSent = info.chunksReceived ?? b.chunksSent + 1;
              b.bytesSent = info.bytesSent ?? b.bytesSent + blob.size;
              updateStudioLiveCounters(info);
            }
          } catch (_) {}
        });
      };

      recorder.start(1000);
      startMicVisualizer(mediaStream);
      b.timerId = setInterval(() => {
        const tEl = $("studioElapsed");
        if (tEl && b.active) tEl.textContent = formatTime((Date.now() - b.startedMs) / 1000);
      }, 1000);

      state.liveStatus = started;
      updateLiveNavUI();
      updateAdminNavUI();
      renderAdminView();
      toast("You are now LIVE! Listeners can tune in.", "ok");
    } catch (err) {
      mediaStream.getTracks().forEach((t) => t.stop());
      toast(err.message || "Could not start live broadcast.", "err");
    }
  }

  async function stopLiveBroadcast() {
    const b = state.broadcast;
    b.active = false;
    clearInterval(b.timerId);
    cancelAnimationFrame(b.rafId);
    b.timerId = null;
    b.rafId = null;
    try {
      if (b.recorder && b.recorder.state !== "inactive") b.recorder.stop();
    } catch (_) {}
    if (b.mediaStream) {
      b.mediaStream.getTracks().forEach((t) => t.stop());
    }
    if (b.audioCtx) {
      b.audioCtx.close().catch(() => {});
    }
    b.recorder = null;
    b.mediaStream = null;
    b.audioCtx = null;
    b.analyser = null;
    b.muted = false;
    try {
      state.liveStatus = await api("/api/admin/live/stop", { method: "POST" });
    } catch (_) {}
    updateLiveNavUI();
    updateAdminNavUI();
    if (state.view === "admin") renderAdminView();
    toast("Live broadcast ended.");
  }

  function startMicVisualizer(stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      src.connect(analyser);
      state.broadcast.audioCtx = ctx;
      state.broadcast.analyser = analyser;
      const data = new Uint8Array(analyser.frequencyBinCount);
      const loop = () => {
        const canvas = $("micCanvas");
        if (canvas && state.broadcast.active) {
          const g = canvas.getContext("2d");
          const w = canvas.width;
          const h = canvas.height;
          g.clearRect(0, 0, w, h);
          analyser.getByteFrequencyData(data);
          const bars = 40;
          const gap = 4;
          const bw = (w - gap * (bars - 1)) / bars;
          for (let i = 0; i < bars; i++) {
            const v = state.broadcast.muted ? 0.04 : (data[i] || 0) / 255;
            const bh = Math.max(4, v * (h - 14));
            const x = i * (bw + gap);
            const y = (h - bh) / 2;
            const grad = g.createLinearGradient(0, y, 0, y + bh);
            grad.addColorStop(0, "#ff9aa1");
            grad.addColorStop(0.5, "#f43f5e");
            grad.addColorStop(1, "#e4b65c");
            g.fillStyle = grad;
            g.fillRect(x, y, bw, bh);
          }
        }
        if (state.broadcast.active) {
          state.broadcast.rafId = requestAnimationFrame(loop);
        }
      };
      loop();
    } catch (_) {}
  }

  async function loadMe() {
    const data = await api("/api/auth/me");
    state.user = data.user;
    renderAuthHeader();
    if (state.user) {
      await Promise.all([loadPlaylists(), loadFavorites(), loadRecent()]);
    } else {
      state.playlists = [];
      state.favorites = [];
      state.recent = [];
      updatePlaylistBadge();
    }
  }

  async function loadLibrary() {
    const data = await api("/api/library?format=all&sort=name");
    state.folders = data.folders || [];
    state.tracks = data.tracks || [];
    $("navTrackCount").textContent = state.tracks.length;
    const nonRootFolders = state.folders.filter((f) => f.parentId !== null);
    $("navFolderCount").textContent = nonRootFolders.length;
    renderSidebarFolders();
  }

  async function loadPlaylists() {
    if (!state.user) return;
    try {
      const data = await api("/api/playlists");
      state.playlists = data.playlists || [];
      updatePlaylistBadge();
    } catch (_) {}
  }

  async function loadFavorites() {
    if (!state.user) return;
    try {
      const data = await api("/api/favorites");
      state.favorites = data.tracks || [];
    } catch (_) {}
  }

  async function loadRecent() {
    if (!state.user) return;
    try {
      const data = await api("/api/recent");
      state.recent = data.tracks || [];
    } catch (_) {}
  }

  function updatePlaylistBadge() {
    const badge = $("navPlaylistCount");
    if (state.user && state.playlists.length > 0) {
      badge.textContent = state.playlists.length;
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  // ------------------------------------------------------------------ Google Sign-In
  function renderAuthHeader() {
    const host = $("authArea");
    if (state.user) {
      const pic = state.user.picture
        ? `<img src="${escapeHtml(state.user.picture)}" alt="" referrerpolicy="no-referrer" />`
        : `<span style="width:28px;height:28px;border-radius:50%;background:var(--gold-soft);color:var(--gold-bright);display:grid;place-items:center;font-weight:700;">${escapeHtml((state.user.name || "U")[0].toUpperCase())}</span>`;
      host.innerHTML = `
        <button class="user-chip" id="userChipBtn" title="Account & Sign Out">
          ${pic}
          <span class="hide-sm">${escapeHtml(state.user.name.split(" ")[0])}</span>
        </button>
      `;
      $("userChipBtn").addEventListener("click", openAccountModal);
    } else {
      host.innerHTML = `
        <button class="pill-btn gold-btn" id="openSignInBtn">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path fill="currentColor" d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z"/>
          </svg>
          <span>Sign In</span>
        </button>
      `;
      $("openSignInBtn").addEventListener("click", () => openSignInModal());
    }
  }

  function requireLogin(callback, reason = "create playlists and save favorites") {
    if (state.user) {
      callback();
      return;
    }
    state.pendingAction = callback;
    openSignInModal(reason);
  }

  function openSignInModal(reason = "create personal playlists and save your listening progress") {
    const hasClientId = state.config && state.config.hasGoogleClientId;
    if (hasClientId) {
      openModal(`
        <h3>Sign in with Google</h3>
        <p>Sign in to ${escapeHtml(reason)}. Your playlists and favorites stay saved to your account.</p>
        <div class="google-btn-host" id="googleSignInButtonHost"></div>
        <p style="font-size:0.76rem;color:var(--text-dim);text-align:center;margin-bottom:0;">
          Browsing and playing audio does not require login.
        </p>
      `);
      mountGoogleButton("googleSignInButtonHost");
    } else {
      openModal(`
        <h3>Sign In Coming Soon</h3>
        <p>Google Sign-In for personal playlists is currently being configured. You can browse and listen to all audio freely in the meantime.</p>
        <div class="modal-actions">
          <button class="pill-btn gold-btn" id="closeModalTemp">Got it</button>
        </div>
      `);
      $("closeModalTemp").onclick = closeModal;
    }
  }

  function mountGoogleButton(elementId) {
    const target = $(elementId);
    if (!target || !state.config?.googleClientId) return;

    const tryInit = () => {
      if (!window.google?.accounts?.id) {
        setTimeout(tryInit, 250);
        return;
      }
      if (!state.gsiReady) {
        window.google.accounts.id.initialize({
          client_id: state.config.googleClientId,
          callback: handleGoogleCredential,
          auto_select: false,
        });
        state.gsiReady = true;
      }
      target.innerHTML = "";
      window.google.accounts.id.renderButton(target, {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        width: 280,
      });
    };
    tryInit();
  }

  async function handleGoogleCredential(response) {
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ credential: response.credential }),
      });
      state.user = data.user;
      closeModal();
      renderAuthHeader();
      await Promise.all([loadLibrary(), loadPlaylists(), loadFavorites(), loadRecent()]);
      toast(`Welcome, ${state.user.name}!`, "ok");
      if (state.pendingAction) {
        const fn = state.pendingAction;
        state.pendingAction = null;
        fn();
      } else {
        renderView();
      }
    } catch (err) {
      toast(err.message || "Google Sign-In failed.", "err");
    }
  }

  function openAccountModal() {
    if (!state.user) return;
    openModal(`
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;">
        ${
          state.user.picture
            ? `<img src="${escapeHtml(state.user.picture)}" alt="" style="width:52px;height:52px;border-radius:50%;border:2px solid var(--gold);" referrerpolicy="no-referrer" />`
            : `<div style="width:52px;height:52px;border-radius:50%;background:var(--gold-soft);color:var(--gold-bright);display:grid;place-items:center;font-size:1.3rem;font-weight:700;">${escapeHtml(state.user.name[0])}</div>`
        }
        <div>
          <h3 style="margin:0;">${escapeHtml(state.user.name)}</h3>
          <div style="font-size:0.82rem;color:var(--text-muted);">${escapeHtml(state.user.email)}</div>
          ${state.user.role === "admin" ? `<span class="fmt-pill" style="margin-top:4px;">Library Owner</span>` : ""}
        </div>
      </div>
      <p style="font-size:0.84rem;">You have <strong>${state.playlists.length}</strong> playlists and <strong>${state.favorites.length}</strong> favorites saved to your account.</p>
      <div class="modal-actions">
        <button class="pill-btn" id="acctCloseBtn">Close</button>
        <button class="pill-btn danger-btn" id="acctLogoutBtn">Sign Out</button>
      </div>
    `);
    $("acctCloseBtn").onclick = closeModal;
    $("acctLogoutBtn").onclick = async () => {
      await api("/api/auth/logout", { method: "POST" });
      state.user = null;
      state.playlists = [];
      state.favorites = [];
      state.recent = [];
      state.activePlaylist = null;
      closeModal();
      renderAuthHeader();
      updatePlaylistBadge();
      await loadLibrary();
      toast("Signed out.");
      if (["playlists", "playlistDetail", "favorites", "recent"].includes(state.view)) {
        navigate("discover");
      } else {
        renderView();
      }
    };
  }

  // ------------------------------------------------------------------ Modal Helpers
  function openModal(html) {
    $("modalBody").innerHTML = html;
    $("modalBackdrop").hidden = false;
  }
  function closeModal() {
    $("modalBackdrop").hidden = true;
    $("modalBody").innerHTML = "";
  }

  // ------------------------------------------------------------------ Playlist Modals
  function openCreatePlaylistModal(onCreated) {
    requireLogin(() => {
      openModal(`
        <h3>Create Playlist</h3>
        <p>Group your favorite bayans for easy listening anytime.</p>
        <form id="createPlForm">
          <div class="form-field">
            <label for="plNameInput">Playlist Name</label>
            <input id="plNameInput" type="text" maxlength="100" placeholder="e.g., Ramadan Reflections" required autofocus />
          </div>
          <div class="form-field">
            <label for="plDescInput">Description (optional)</label>
            <textarea id="plDescInput" rows="2" maxlength="300" placeholder="Short note about this collection..."></textarea>
          </div>
          <div class="modal-actions">
            <button type="button" class="pill-btn" id="plCancelBtn">Cancel</button>
            <button type="submit" class="pill-btn gold-btn">Create Playlist</button>
          </div>
        </form>
      `);
      $("plCancelBtn").onclick = closeModal;
      $("createPlForm").onsubmit = async (e) => {
        e.preventDefault();
        const name = $("plNameInput").value.trim();
        const description = $("plDescInput").value.trim();
        if (!name) return;
        try {
          const data = await api("/api/playlists", {
            method: "POST",
            body: JSON.stringify({ name, description }),
          });
          await loadPlaylists();
          closeModal();
          toast(`Playlist "${name}" created!`, "ok");
          if (onCreated) onCreated(data.playlist);
          else navigate("playlistDetail", { playlistId: data.playlist.id });
        } catch (err) {
          toast(err.message, "err");
        }
      };
    }, "create and save your own playlists");
  }

  function openAddToPlaylistModal(track) {
    if (!track) return;
    requireLogin(async () => {
      await loadPlaylists();
      const rows = state.playlists
        .map((pl) => {
          const already = (pl.trackIds || []).includes(track.id);
          return `
            <div class="pl-pick-item" data-pl-id="${pl.id}">
              <div>
                <div style="font-weight:600;font-size:0.9rem;">${escapeHtml(pl.name)}</div>
                <div style="font-size:0.74rem;color:var(--text-dim);">${pl.trackCount} tracks</div>
              </div>
              <span class="fmt-pill ${already ? "" : "wma"}" style="${already ? "" : "background:transparent;color:var(--gold-bright);border-color:var(--border-strong);"}">
                ${already ? "Added" : "＋ Add"}
              </span>
            </div>
          `;
        })
        .join("");
      openModal(`
        <h3>Add to Playlist</h3>
        <p style="margin-bottom:12px;">${escapeHtml(track.title)}</p>
        <div class="pl-pick-list" id="plPickList">
          ${rows || `<div style="text-align:center;color:var(--text-dim);padding:18px 0;font-size:0.86rem;">No playlists yet. Create your first one below!</div>`}
        </div>
        <div class="modal-actions">
          <button class="pill-btn" id="plPickClose">Close</button>
          <button class="pill-btn gold-btn" id="plPickNew">＋ New Playlist</button>
        </div>
      `);
      $("plPickClose").onclick = closeModal;
      $("plPickNew").onclick = () => {
        openCreatePlaylistModal(async (pl) => {
          try {
            await api(`/api/playlists/${pl.id}/tracks`, {
              method: "POST",
              body: JSON.stringify({ trackId: track.id }),
            });
            await loadPlaylists();
            toast(`Added to "${pl.name}"!`, "ok");
          } catch (err) {
            toast(err.message, "err");
          }
        });
      };
      $("plPickList").querySelectorAll(".pl-pick-item").forEach((el) => {
        el.onclick = async () => {
          const pid = el.dataset.plId;
          try {
            await api(`/api/playlists/${pid}/tracks`, {
              method: "POST",
              body: JSON.stringify({ trackId: track.id }),
            });
            await loadPlaylists();
            closeModal();
            toast("Added to playlist!", "ok");
          } catch (err) {
            toast(err.message, "err");
          }
        };
      });
    }, "add bayans to your playlists");
  }

  async function toggleFavorite(track) {
    if (!track) return;
    requireLogin(async () => {
      try {
        const res = await api("/api/favorites/toggle", {
          method: "POST",
          body: JSON.stringify({ trackId: track.id }),
        });
        const isFav = res.isFavorite;
        track.isFavorite = isFav;
        const found = state.tracks.find((t) => t.id === track.id);
        if (found) found.isFavorite = isFav;
        if (state.currentTrack?.id === track.id) {
          state.currentTrack.isFavorite = isFav;
          updatePlayerFavUI();
        }
        await loadFavorites();
        renderView();
        toast(isFav ? "Saved to Favorites" : "Removed from Favorites", isFav ? "ok" : "info");
      } catch (err) {
        toast(err.message, "err");
      }
    }, "save tracks to your Favorites");
  }

  // ------------------------------------------------------------------ Audio Playback Engine
  function playTrack(track, queueList = null) {
    if (!track) return;

    if (!track.isPlayable) {
      openModal(`
        <h3>Audio Format Not Supported</h3>
        <p><strong>${escapeHtml(track.title)}</strong> is in <code>.wma</code> format, which web browsers cannot play directly.</p>
        <p style="font-size:0.83rem;">Please check back once an MP3 version is available for streaming.</p>
        <div class="modal-actions">
          <button class="pill-btn gold-btn" id="wmaClose">Close</button>
        </div>
      `);
      $("wmaClose").onclick = closeModal;
      return;
    }

    if (!track.streamUrl) {
      toast("This audio track is temporarily unavailable.", "err");
      return;
    }

    if (queueList && queueList.length > 0) {
      state.queue = queueList.filter((t) => t.isPlayable);
      state.queueIndex = state.queue.findIndex((t) => t.id === track.id);
    } else if (state.queue.findIndex((t) => t.id === track.id) === -1) {
      state.queue = [track, ...state.queue];
      state.queueIndex = 0;
    } else {
      state.queueIndex = state.queue.findIndex((t) => t.id === track.id);
    }

    state.isListeningLive = false;
    state.currentTrack = track;
    audio.src = track.streamUrl;
    audio.playbackRate = parseFloat($("speedSelect").value) || 1;
    audio.play().catch((err) => {
      console.warn("Playback error:", err);
      toast("Could not start playback. Please try again.", "err");
    });

    // Resume from saved position if > 5s and not at the very end
    const saved = track.progress || getLocalProgress(track.id);
    if (saved && saved.position > 5 && (!saved.duration || saved.position < saved.duration - 15)) {
      const onMeta = () => {
        if (saved.position < audio.duration - 10) {
          audio.currentTime = saved.position;
          toast(`Resumed from ${formatTime(saved.position)}`);
        }
        audio.removeEventListener("loadedmetadata", onMeta);
      };
      audio.addEventListener("loadedmetadata", onMeta);
    }

    updatePlayerUI();
    updateQueueUI();
    updateMediaSession(track);
    highlightPlayingRows();
  }

  function togglePlayPause() {
    if (!state.currentTrack) {
      const first = state.tracks.find((t) => t.isPlayable);
      if (first) playTrack(first, state.tracks);
      else toast("No playable audio tracks available right now.", "info");
      return;
    }
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  function playNext() {
    if (!state.queue.length) return;
    if (state.repeat === "one" && state.currentTrack) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    let idx = state.queueIndex;
    if (state.shuffle && state.queue.length > 1) {
      let nextIdx = idx;
      while (nextIdx === idx) nextIdx = Math.floor(Math.random() * state.queue.length);
      idx = nextIdx;
    } else {
      idx += 1;
      if (idx >= state.queue.length) {
        if (state.repeat === "all") idx = 0;
        else {
          audio.pause();
          return;
        }
      }
    }
    state.queueIndex = idx;
    playTrack(state.queue[idx]);
  }

  function playPrev() {
    if (!state.queue.length) return;
    if (audio.currentTime > 4) {
      audio.currentTime = 0;
      return;
    }
    let idx = state.queueIndex - 1;
    if (idx < 0) idx = state.repeat === "all" ? state.queue.length - 1 : 0;
    state.queueIndex = idx;
    playTrack(state.queue[idx]);
  }

  function updatePlayerUI() {
    const t = state.currentTrack;
    $("playerTitle").textContent = t ? t.title : "Select a bayan to play";
    $("playerSub").textContent = t ? `${t.collection} · ${t.ext.toUpperCase()} · ${formatBytes(t.sizeBytes)}` : "Baytul-Eman · Life for souls";
    $("npTitle").textContent = t ? t.title : "Select a bayan to play";
    $("npFolder").textContent = t ? t.collection : "Baytul-Eman";
    $("npMeta").textContent = t ? `${t.ext.toUpperCase()} · ${formatBytes(t.sizeBytes)}${t.modifiedTime ? ` · ${formatDate(t.modifiedTime)}` : ""}` : "—";
    updatePlayerFavUI();
  }

  function updatePlayerFavUI() {
    const isFav = !!(state.currentTrack && state.currentTrack.isFavorite);
    const btn = $("playerFavBtn");
    btn.textContent = isFav ? "♥" : "♡";
    btn.classList.toggle("fav-on", isFav);
    const npBtn = $("npFavBtn");
    npBtn.textContent = isFav ? "♥ Favorited" : "♡ Favorite";
    npBtn.classList.toggle("active", isFav);
  }

  function highlightPlayingRows() {
    document.querySelectorAll(".track-row").forEach((row) => {
      row.classList.toggle("playing", !!(state.currentTrack && row.dataset.trackId === state.currentTrack.id));
    });
  }

  function updateQueueUI() {
    $("queueCount").textContent = `${state.queue.length} track${state.queue.length === 1 ? "" : "s"}`;
    const list = $("queueList");
    if (!state.queue.length) {
      list.innerHTML = `<div style="padding:28px 16px;text-align:center;color:var(--text-dim);font-size:0.84rem;">Your queue is empty. Click any track to start listening.</div>`;
      return;
    }
    list.innerHTML = state.queue
      .map(
        (t, idx) => `
        <div class="queue-item ${idx === state.queueIndex ? "current" : ""}" data-q-idx="${idx}">
          <span style="font-size:0.75rem;color:var(--text-dim);width:20px;text-align:center;">${idx === state.queueIndex ? "▶" : idx + 1}</span>
          <div class="queue-item-meta">
            <div class="queue-item-title">${escapeHtml(t.title)}</div>
            <div class="queue-item-sub">${escapeHtml(t.collection)}</div>
          </div>
          <button class="icon-btn" data-q-remove="${idx}" title="Remove from queue" style="width:26px;height:26px;font-size:0.8rem;">×</button>
        </div>
      `
      )
      .join("");
    list.querySelectorAll(".queue-item").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-q-remove]")) return;
        const idx = parseInt(el.dataset.qIdx, 10);
        state.queueIndex = idx;
        playTrack(state.queue[idx]);
      });
    });
    list.querySelectorAll("[data-q-remove]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.qRemove, 10);
        state.queue.splice(idx, 1);
        if (idx < state.queueIndex) state.queueIndex--;
        else if (idx === state.queueIndex) state.queueIndex = Math.min(state.queueIndex, state.queue.length - 1);
        updateQueueUI();
      });
    });
  }

  function updateMediaSession(track) {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.collection,
      album: "Baytul-Eman",
    });
    navigator.mediaSession.setActionHandler("play", () => audio.play());
    navigator.mediaSession.setActionHandler("pause", () => audio.pause());
    navigator.mediaSession.setActionHandler("previoustrack", playPrev);
    navigator.mediaSession.setActionHandler("nexttrack", playNext);
    navigator.mediaSession.setActionHandler("seekbackward", () => {
      audio.currentTime = Math.max(0, audio.currentTime - 15);
    });
    navigator.mediaSession.setActionHandler("seekforward", () => {
      audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 15);
    });
  }

  function openSleepTimerModal() {
    const options = [0, 15, 30, 45, 60, 90];
    openModal(`
      <h3>Sleep Timer</h3>
      <p>Automatically pause playback after a set time — ideal for late-night bayans.</p>
      <div class="chip-row" style="gap:8px;margin-bottom:16px;">
        ${options
          .map(
            (m) =>
              `<button class="pill-btn ${m === 0 && !state.sleepEndTime ? "gold-btn" : ""}" data-sleep-min="${m}">${m === 0 ? "Turn Off" : `${m} min`}</button>`
          )
          .join("")}
      </div>
    `);
    $("modalBody")
      .querySelectorAll("[data-sleep-min]")
      .forEach((btn) => {
        btn.onclick = () => {
          const mins = parseInt(btn.dataset.sleepMin, 10);
          setSleepTimer(mins);
          closeModal();
        };
      });
  }

  function setSleepTimer(mins) {
    clearTimeout(state.sleepTimerId);
    clearInterval(state.sleepTickId);
    if (!mins) {
      state.sleepEndTime = 0;
      $("sleepPill").hidden = true;
      $("sleepTimerBtn").classList.remove("active");
      toast("Sleep timer turned off.");
      return;
    }
    state.sleepEndTime = Date.now() + mins * 60 * 1000;
    $("sleepTimerBtn").classList.add("active");
    $("sleepPill").hidden = false;
    const updateLabel = () => {
      const rem = Math.max(0, Math.ceil((state.sleepEndTime - Date.now()) / 1000));
      $("sleepRemaining").textContent = formatTime(rem);
    };
    updateLabel();
    state.sleepTickId = setInterval(updateLabel, 1000);
    state.sleepTimerId = setTimeout(() => {
      audio.pause();
      setSleepTimer(0);
      toast("Sleep timer ended — playback paused.", "ok");
    }, mins * 60 * 1000);
    toast(`Sleep timer set for ${mins} minutes.`, "ok");
  }

  function persistProgress(force = false) {
    if (!state.currentTrack) return;
    const now = Date.now();
    if (!force && now - state.lastSavedProgress < 10000) return;
    state.lastSavedProgress = now;
    const pos = audio.currentTime || 0;
    const dur = audio.duration || 0;
    if (pos < 2) return;
    setLocalProgress(state.currentTrack.id, pos, dur);
    if (state.user) {
      api("/api/progress", {
        method: "POST",
        body: JSON.stringify({ trackId: state.currentTrack.id, position: pos, duration: dur }),
      }).catch(() => {});
    }
  }

  // Smooth audio-reactive visualizer (zero CORS errors on streamed audio)
  let vizRaf = null;
  function startVisualizer() {
    const canvas = $("visualizerCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const bars = 48;
    let phase = 0;
    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      const playing = !audio.paused && !audio.ended;
      phase += playing ? 0.065 : 0.015;
      const gap = 4;
      const bw = (w - gap * (bars - 1)) / bars;
      for (let i = 0; i < bars; i++) {
        const norm = i / bars;
        const env = Math.sin(norm * Math.PI);
        const wave =
          Math.abs(Math.sin(phase * 1.4 + i * 0.34)) * 0.55 +
          Math.abs(Math.sin(phase * 0.8 - i * 0.19)) * 0.45;
        const amp = playing ? (0.14 + wave * 0.82 * env) : (0.06 + 0.04 * env);
        const bh = Math.max(4, amp * (h - 16));
        const x = i * (bw + gap);
        const y = (h - bh) / 2;
        const grad = ctx.createLinearGradient(0, y, 0, y + bh);
        grad.addColorStop(0, "#f6d58e");
        grad.addColorStop(0.55, "#22c58b");
        grad.addColorStop(1, "#0f766e");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(x, y, bw, bh, 4) : ctx.rect(x, y, bw, bh);
        ctx.fill();
      }
      if (!$("nowPlayingOverlay").hidden) {
        vizRaf = requestAnimationFrame(draw);
      } else {
        vizRaf = null;
      }
    };
    if (!vizRaf) draw();
  }

  // ------------------------------------------------------------------ Filtering & Helpers
  function getFolderChildrenMap() {
    const map = {};
    state.folders.forEach((f) => {
      const k = f.parentId || "__root__";
      if (!map[k]) map[k] = [];
      map[k].push(f);
    });
    return map;
  }

  function getDescendantFolderIds(folderId) {
    const map = getFolderChildrenMap();
    const out = new Set([folderId]);
    const walk = (id) => {
      (map[id] || []).forEach((child) => {
        out.add(child.id);
        walk(child.id);
      });
    };
    walk(folderId);
    return out;
  }

  function filterTracks(list) {
    let out = list.slice();
    if (state.formatFilter === "mp3") out = out.filter((t) => t.ext === "mp3");
    else if (state.formatFilter === "wma") out = out.filter((t) => t.ext === "wma");
    else if (state.formatFilter === "playable") out = out.filter((t) => t.isPlayable);

    if (state.search) {
      const q = state.search.toLowerCase();
      out = out.filter((t) => `${t.title} ${t.name} ${t.collection}`.toLowerCase().includes(q));
    }

    if (state.sortBy === "newest") out.sort((a, b) => (b.modifiedTime || "").localeCompare(a.modifiedTime || ""));
    else if (state.sortBy === "size") out.sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
    else if (state.sortBy === "folder") out.sort((a, b) => `${a.collection} ${a.title}`.localeCompare(`${b.collection} ${b.title}`));
    else out.sort((a, b) => a.title.localeCompare(b.title));

    return out;
  }

  // ------------------------------------------------------------------ Navigation & Rendering
  function navigate(view, opts = {}) {
    state.view = view;
    if (opts.folderId !== undefined) state.activeFolderId = opts.folderId;
    if (opts.playlistId !== undefined) state.activePlaylistId = opts.playlistId;

    document.querySelectorAll(".nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view || (view === "playlistDetail" && b.dataset.view === "playlists"));
    });
    document.querySelectorAll(".folder-link").forEach((b) => {
      b.classList.toggle("active", view === "folder" && b.dataset.folderId === state.activeFolderId);
    });
    closeMobileSidebar();
    $("mainContent").scrollTop = 0;

    if (view === "playlistDetail" && opts.playlistId) {
      loadAndRenderPlaylistDetail(opts.playlistId);
      return;
    }
    if (view === "playlists" && state.user) {
      loadPlaylists().then(renderView);
      return;
    }
    if (view === "favorites" && state.user) {
      loadFavorites().then(renderView);
      return;
    }
    if (view === "recent" && state.user) {
      loadRecent().then(renderView);
      return;
    }
    if (view === "upload" && state.user) {
      loadMyUploads().then(renderView);
      return;
    }
    if (view === "admin" && state.admin) {
      Promise.all([loadAdminUploads(), loadAdminNotifications()]).then(() => {
        updateAdminNavUI();
        renderView();
      });
      return;
    }
    renderView();
  }

  function renderSidebarFolders() {
    const list = $("sidebarFoldersList");
    const folders = state.folders.filter((f) => f.parentId !== null);
    list.innerHTML = folders
      .map(
        (f) => `
        <button class="folder-link ${f.depth > 1 ? "nested" : ""} ${state.view === "folder" && state.activeFolderId === f.id ? "active" : ""}" data-folder-id="${escapeHtml(f.id)}" title="${escapeHtml(f.name)}">
          <span>${f.depth > 1 ? "↳" : "◈"}</span>
          <span class="fl-name">${escapeHtml(f.name)}</span>
          <span style="font-size:0.68rem;color:var(--text-dim);">${f.totalCount || ""}</span>
        </button>
      `
      )
      .join("");
    list.querySelectorAll(".folder-link").forEach((btn) => {
      btn.onclick = () => navigate("folder", { folderId: btn.dataset.folderId });
    });
  }

  function renderView() {
    if (state.search && !["library", "folder", "favorites", "recent", "playlistDetail"].includes(state.view)) {
      renderTrackCollectionView("Search Results", `Showing matches for "${state.search}"`, filterTracks(state.tracks), true);
      return;
    }
    switch (state.view) {
      case "discover":
        renderDiscover();
        break;
      case "library":
        renderTrackCollectionView("All Audio", "Browse and listen to the complete Baytul-Eman collection", filterTracks(state.tracks), true);
        break;
      case "collections":
        renderCollections();
        break;
      case "folder": {
        const folder = state.folders.find((f) => f.id === state.activeFolderId);
        const ids = folder ? getDescendantFolderIds(folder.id) : new Set();
        const tracks = filterTracks(state.tracks.filter((t) => ids.has(t.folderId)));
        renderTrackCollectionView(
          folder ? folder.name : "Collection",
          "Audio Collection",
          tracks,
          true,
          folder
        );
        break;
      }
      case "playlists":
        renderPlaylists();
        break;
      case "playlistDetail":
        renderPlaylistDetail();
        break;
      case "favorites":
        renderFavorites();
        break;
      case "recent":
        renderRecent();
        break;
      case "upload":
        renderUploadView();
        break;
      case "live":
        renderLiveView();
        break;
      case "admin":
        renderAdminView();
        break;
      default:
        renderDiscover();
    }
  }

  function renderSetupBanner() {
    return "";
  }

  function bindBannerActions() {}

  function renderCollectionCards(folders) {
    const palettes = ["", "emerald", "teal"];
    const icons = ["◈", "☾", "✦", "❖", "♫"];
    return `
      <div class="card-grid">
        ${folders
          .map(
            (f, i) => `
          <div class="collection-card" data-open-folder="${escapeHtml(f.id)}">
            <div class="col-icon ${palettes[i % palettes.length]}">${icons[i % icons.length]}</div>
            <div>
              <div class="col-title">${escapeHtml(f.name)}</div>
              <div class="col-path">Audio Collection</div>
            </div>
            <div class="col-foot">
              <span>${f.totalCount || 0} audio file${f.totalCount === 1 ? "" : "s"}</span>
              <button class="col-play" data-play-folder="${escapeHtml(f.id)}" title="Play collection">▶</button>
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    `;
  }

  function bindCollectionCards() {
    viewRoot.querySelectorAll("[data-open-folder]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-play-folder]")) return;
        navigate("folder", { folderId: card.dataset.openFolder });
      });
    });
    viewRoot.querySelectorAll("[data-play-folder]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const ids = getDescendantFolderIds(btn.dataset.playFolder);
        const list = state.tracks.filter((t) => ids.has(t.folderId) && t.isPlayable);
        if (list.length) playTrack(list[0], list);
        else {
          toast("No playable tracks in this collection.", "info");
          navigate("folder", { folderId: btn.dataset.playFolder });
        }
      });
    });
  }

  function renderLiveBanner() {
    const st = state.liveStatus;
    if (!st || !st.isLive) return "";
    return `
      <div class="live-banner">
        <div>
          <div class="live-banner-badge">Live Now · ${st.listeners || 0} listening</div>
          <div style="font-weight:700;font-size:1.05rem;">${escapeHtml(st.title || "Live Bayan")}</div>
          <div style="font-size:0.82rem;color:var(--text-muted);">${escapeHtml(st.speaker || "Baytul-Eman")}</div>
        </div>
        <button class="pill-btn live-btn" id="heroListenLiveBtn">▶ Listen Live</button>
      </div>
    `;
  }

  function renderDiscover() {
    const counts = state.config?.counts || {};
    const topFolders = state.folders.filter((f) => f.depth === 1);
    const featured = state.tracks.slice(0, 12);

    viewRoot.innerHTML = `
      ${renderLiveBanner()}
      <section class="hero">
        <div class="hero-inner">
          <div class="hero-copy">
            <div class="eyebrow">✦ Spiritual Audio Library</div>
            <h1>Baytul-Eman</h1>
            <div class="hero-tagline">Life for souls</div>
            <p>Listen to timeless bayans, reminders, and reflections. Effortless playback with sleep timer, speed control, and personal playlists.</p>
            <div class="hero-btns">
              <button class="pill-btn gold-btn" id="heroPlayBtn">▶ Start Listening</button>
              <button class="pill-btn" id="heroCreatePlBtn">＋ Create Playlist</button>
            </div>
          </div>
          <div class="hero-stats">
            <div class="stat-tile">
              <div class="stat-num">${counts.tracks || state.tracks.length}</div>
              <div class="stat-lbl">Total Audio</div>
            </div>
            <div class="stat-tile">
              <div class="stat-num">${counts.playable || 0}</div>
              <div class="stat-lbl">Streamable</div>
            </div>
            <div class="stat-tile">
              <div class="stat-num">${counts.folders || 7}</div>
              <div class="stat-lbl">Collections</div>
            </div>
            <div class="stat-tile">
              <div class="stat-num">${counts.playlists || 0}</div>
              <div class="stat-lbl">Playlists</div>
            </div>
          </div>
        </div>
      </section>

      <div class="section-head">
        <div>
          <h2>Collections</h2>
          <div class="sub">Curated topics and series</div>
        </div>
        <button class="text-btn" id="seeAllCols">View All Collections →</button>
      </div>
      ${renderCollectionCards(topFolders)}

      <div class="section-head">
        <div>
          <h2>Quick Play</h2>
          <div class="sub">Highlights from the Baytul-Eman library</div>
        </div>
        <button class="text-btn" id="seeAllTracks">Browse All Audio →</button>
      </div>
      ${renderTrackList(featured)}
    `;

    bindCollectionCards();
    bindTrackRows(featured);
    $("heroPlayBtn").onclick = () => {
      const first = state.tracks.find((t) => t.isPlayable);
      if (first) playTrack(first, state.tracks);
    };
    const liveBtn = $("heroListenLiveBtn");
    if (liveBtn) liveBtn.onclick = listenLive;
    $("heroCreatePlBtn").onclick = () => openCreatePlaylistModal();
    $("seeAllCols").onclick = () => navigate("collections");
    $("seeAllTracks").onclick = () => navigate("library");
  }

  function renderCollections() {
    const folders = state.folders.filter((f) => f.parentId !== null);
    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>All Collections</h2>
          <div class="sub">${folders.length} audio collections available</div>
        </div>
      </div>
      ${renderCollectionCards(folders)}
    `;
    bindCollectionCards();
  }

  function renderTrackToolbar(trackCount) {
    return `
      <div class="toolbar">
        <div class="chip-row">
          <button class="chip ${state.formatFilter === "all" ? "active" : ""}" data-fmt="all">All (${trackCount})</button>
          <button class="chip ${state.formatFilter === "mp3" ? "active" : ""}" data-fmt="mp3">MP3</button>
          <button class="chip ${state.formatFilter === "wma" ? "active" : ""}" data-fmt="wma">WMA</button>
        </div>
        <select class="select-sm" id="sortSelect" aria-label="Sort tracks">
          <option value="name" ${state.sortBy === "name" ? "selected" : ""}>Sort: Title (A–Z)</option>
          <option value="folder" ${state.sortBy === "folder" ? "selected" : ""}>Sort: Collection</option>
          <option value="newest" ${state.sortBy === "newest" ? "selected" : ""}>Sort: Newest</option>
          <option value="size" ${state.sortBy === "size" ? "selected" : ""}>Sort: Size</option>
        </select>
      </div>
    `;
  }

  function bindTrackToolbar() {
    viewRoot.querySelectorAll("[data-fmt]").forEach((btn) => {
      btn.onclick = () => {
        state.formatFilter = btn.dataset.fmt;
        renderView();
      };
    });
    const sel = $("sortSelect");
    if (sel) {
      sel.onchange = () => {
        state.sortBy = sel.value;
        renderView();
      };
    }
  }

  function renderTrackList(tracks, opts = {}) {
    if (!tracks.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon">♫</div>
          <h3>No tracks found</h3>
          <p>Try clearing your search or switching the format filter.</p>
        </div>
      `;
    }
    return `
      <div class="track-head">
        <span>#</span>
        <span>Title</span>
        <span class="th-folder">Collection</span>
        <span>Format</span>
        <span class="th-size" style="text-align:right;">Size</span>
        <span style="text-align:right;">Actions</span>
      </div>
      <div class="track-table">
        ${tracks
          .map((t, idx) => {
            const isPlaying = state.currentTrack?.id === t.id;
            const prog = t.progress || getLocalProgress(t.id);
            const resumeTag = prog && prog.position > 15 && (!prog.duration || prog.position < prog.duration - 20)
              ? ` · Resume ${formatTime(prog.position)}`
              : "";
            return `
            <div class="track-row ${isPlaying ? "playing" : ""}" data-track-id="${escapeHtml(t.id)}">
              <div class="tr-idx" data-play-idx="${idx}" title="Play">
                ${isPlaying ? "♫" : idx + 1}
              </div>
              <div class="tr-main" data-play-idx="${idx}">
                <div class="tr-title">${escapeHtml(t.title)}</div>
                <div class="tr-sub">${escapeHtml(t.name)}${resumeTag}</div>
              </div>
              <div class="tr-folder" title="${escapeHtml(t.collection)}">${escapeHtml(t.collection)}</div>
              <div><span class="fmt-pill ${t.isPlayable ? "" : "wma"}">${escapeHtml(t.ext)}</span></div>
              <div class="tr-size">${formatBytes(t.sizeBytes)}</div>
              <div class="tr-actions">
                <button class="icon-btn ${t.isFavorite ? "fav-on" : ""}" data-fav-idx="${idx}" title="Favorite">${t.isFavorite ? "♥" : "♡"}</button>
                <button class="icon-btn" data-pl-idx="${idx}" title="Add to playlist">＋</button>
                ${
                  opts.onRemoveLabel
                    ? `<button class="icon-btn" data-rm-idx="${idx}" title="${escapeHtml(opts.onRemoveLabel)}" style="color:var(--danger);">×</button>`
                    : ""
                }
              </div>
            </div>
          `;
          })
          .join("")}
      </div>
    `;
  }

  function bindTrackRows(tracks, onRemove = null) {
    viewRoot.querySelectorAll("[data-play-idx]").forEach((el) => {
      el.onclick = () => playTrack(tracks[parseInt(el.dataset.playIdx, 10)], tracks);
    });
    viewRoot.querySelectorAll("[data-fav-idx]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        toggleFavorite(tracks[parseInt(btn.dataset.favIdx, 10)]);
      };
    });
    viewRoot.querySelectorAll("[data-pl-idx]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        openAddToPlaylistModal(tracks[parseInt(btn.dataset.plIdx, 10)]);
      };
    });
    if (onRemove) {
      viewRoot.querySelectorAll("[data-rm-idx]").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          onRemove(tracks[parseInt(btn.dataset.rmIdx, 10)]);
        };
      });
    }
    bindBannerActions();
  }

  function renderTrackCollectionView(title, subtitle, tracks, showToolbar = false, folder = null) {
    const playable = tracks.filter((t) => t.isPlayable);
    const subfolders = folder ? state.folders.filter((f) => f.parentId === folder.id) : [];

    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>${escapeHtml(title)}</h2>
          <div class="sub">${escapeHtml(subtitle)}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${playable.length ? `<button class="pill-btn gold-btn" id="colPlayAllBtn">▶ Play All (${playable.length})</button>` : ""}
        </div>
      </div>
      ${subfolders.length ? `<div style="margin-bottom:20px;">${renderCollectionCards(subfolders)}</div>` : ""}
      ${showToolbar ? renderTrackToolbar(tracks.length) : ""}
      ${renderTrackList(tracks)}
    `;
    bindBannerActions();
    bindCollectionCards();
    bindTrackToolbar();
    bindTrackRows(tracks);
    const playAll = $("colPlayAllBtn");
    if (playAll) playAll.onclick = () => playTrack(playable[0], playable);
  }

  function renderAuthGate(title, desc) {
    viewRoot.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">✦</div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(desc)}</p>
        <button class="pill-btn gold-btn" id="gateSignInBtn">Sign in with Google</button>
      </div>
    `;
    $("gateSignInBtn").onclick = () => openSignInModal(desc);
  }

  function renderPlaylists() {
    if (!state.user) {
      renderAuthGate(
        "Sign in to Create Playlists",
        "Log in with your Google account to create custom playlists, save favorites, and resume listening across sessions."
      );
      return;
    }
    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>My Playlists</h2>
          <div class="sub">Saved for ${escapeHtml(state.user.email)}</div>
        </div>
        <button class="pill-btn gold-btn" id="createPlPageBtn">＋ New Playlist</button>
      </div>
      ${
        state.playlists.length
          ? `<div class="card-grid">
              ${state.playlists
                .map(
                  (pl) => `
                <div class="collection-card" data-open-pl="${pl.id}">
                  <div class="col-icon">≡</div>
                  <div>
                    <div class="col-title">${escapeHtml(pl.name)}</div>
                    <div class="col-path">${escapeHtml(pl.description || "Personal playlist")}</div>
                  </div>
                  <div class="col-foot">
                    <span>${pl.trackCount} track${pl.trackCount === 1 ? "" : "s"}</span>
                    <span style="color:var(--gold-bright);font-weight:600;">Open →</span>
                  </div>
                </div>
              `
                )
                .join("")}
            </div>`
          : `<div class="empty-state">
              <div class="empty-icon">≡</div>
              <h3>No playlists yet</h3>
              <p>Create your first playlist to organize favorite bayans, Hajj reflections, or Ramadan talks.</p>
              <button class="pill-btn gold-btn" id="emptyCreatePlBtn">＋ Create First Playlist</button>
            </div>`
      }
    `;
    const btn = $("createPlPageBtn");
    if (btn) btn.onclick = () => openCreatePlaylistModal();
    const ebtn = $("emptyCreatePlBtn");
    if (ebtn) ebtn.onclick = () => openCreatePlaylistModal();
    viewRoot.querySelectorAll("[data-open-pl]").forEach((el) => {
      el.onclick = () => navigate("playlistDetail", { playlistId: parseInt(el.dataset.openPl, 10) });
    });
  }

  async function loadAndRenderPlaylistDetail(pid) {
    if (!state.user) {
      renderPlaylists();
      return;
    }
    try {
      const data = await api(`/api/playlists/${pid}`);
      state.activePlaylist = data.playlist;
      renderPlaylistDetail();
    } catch (err) {
      toast(err.message, "err");
      navigate("playlists");
    }
  }

  function renderPlaylistDetail() {
    const pl = state.activePlaylist;
    if (!pl) return renderPlaylists();
    const tracks = pl.tracks || [];
    const playable = tracks.filter((t) => t.isPlayable);
    viewRoot.innerHTML = `
      <button class="text-btn" id="backToPls" style="margin-bottom:10px;">← Back to Playlists</button>
      <div class="pl-header">
        <div>
          <div class="eyebrow">Playlist</div>
          <h2>${escapeHtml(pl.name)}</h2>
          <p>${escapeHtml(pl.description || "Personal playlist")} · ${tracks.length} track${tracks.length === 1 ? "" : "s"}</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${playable.length ? `<button class="pill-btn gold-btn" id="plPlayAll">▶ Play All</button>` : ""}
          <button class="pill-btn" id="plEditBtn">Edit</button>
          <button class="pill-btn danger-btn" id="plDeleteBtn">Delete</button>
        </div>
      </div>
      ${renderTrackList(tracks, { onRemoveLabel: "Remove from playlist" })}
    `;
    $("backToPls").onclick = () => navigate("playlists");
    const playAll = $("plPlayAll");
    if (playAll) playAll.onclick = () => playTrack(playable[0], playable);
    $("plEditBtn").onclick = () => {
      openModal(`
        <h3>Edit Playlist</h3>
        <form id="editPlForm">
          <div class="form-field">
            <label>Playlist Name</label>
            <input id="editPlName" type="text" required maxlength="100" value="${escapeHtml(pl.name)}" />
          </div>
          <div class="form-field">
            <label>Description</label>
            <textarea id="editPlDesc" rows="2" maxlength="300">${escapeHtml(pl.description || "")}</textarea>
          </div>
          <div class="modal-actions">
            <button type="button" class="pill-btn" id="editCancel">Cancel</button>
            <button type="submit" class="pill-btn gold-btn">Save Changes</button>
          </div>
        </form>
      `);
      $("editCancel").onclick = closeModal;
      $("editPlForm").onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api(`/api/playlists/${pl.id}`, {
            method: "PATCH",
            body: JSON.stringify({ name: $("editPlName").value.trim(), description: $("editPlDesc").value.trim() }),
          });
          await loadPlaylists();
          closeModal();
          toast("Playlist updated.", "ok");
          loadAndRenderPlaylistDetail(pl.id);
        } catch (err) {
          toast(err.message, "err");
        }
      };
    };
    $("plDeleteBtn").onclick = async () => {
      if (!confirm(`Delete playlist "${pl.name}"?`)) return;
      try {
        await api(`/api/playlists/${pl.id}`, { method: "DELETE" });
        await loadPlaylists();
        toast("Playlist deleted.");
        navigate("playlists");
      } catch (err) {
        toast(err.message, "err");
      }
    };
    bindTrackRows(tracks, async (track) => {
      try {
        await api(`/api/playlists/${pl.id}/tracks/${encodeURIComponent(track.id)}`, { method: "DELETE" });
        await loadPlaylists();
        toast("Removed from playlist.");
        loadAndRenderPlaylistDetail(pl.id);
      } catch (err) {
        toast(err.message, "err");
      }
    });
  }

  function renderFavorites() {
    if (!state.user) {
      renderAuthGate(
        "Sign in for Favorites",
        "Sign in with Google to heart your favorite bayans and revisit them anytime."
      );
      return;
    }
    renderTrackCollectionView("Favorites", "Tracks you've saved with ♥", filterTracks(state.favorites), false);
  }

  function renderRecent() {
    if (!state.user) {
      renderAuthGate(
        "Sign in for Listening History",
        "Sign in with Google to automatically resume long bayans right where you paused."
      );
      return;
    }
    renderTrackCollectionView("Recently Played", "Resume right where you left off", filterTracks(state.recent), false);
  }

  // ------------------------------------------------------------------ Mobile Sidebar
  function closeMobileSidebar() {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.remove("open");
  }

  // ------------------------------------------------------------------ Event Bindings
  function bindGlobalEvents() {
    $("brandHome").onclick = () => navigate("discover");
    $("mobileMenuBtn").onclick = () => {
      $("sidebar").classList.toggle("open");
      $("sidebarBackdrop").classList.toggle("open");
    };
    $("sidebarBackdrop").onclick = closeMobileSidebar;

    document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
      btn.onclick = () => navigate(btn.dataset.view);
    });
    $("btnNewPlaylistSide").onclick = () => openCreatePlaylistModal();

    // Search
    const searchInput = $("searchInput");
    const searchClear = $("searchClear");
    searchInput.addEventListener("input", () => {
      state.search = searchInput.value.trim();
      searchClear.hidden = !state.search;
      renderView();
    });
    searchClear.onclick = () => {
      state.search = "";
      searchInput.value = "";
      searchClear.hidden = true;
      renderView();
    };

    // Player Controls
    $("playPauseBtn").onclick = togglePlayPause;
    $("prevBtn").onclick = playPrev;
    $("nextBtn").onclick = playNext;
    $("back15Btn").onclick = () => (audio.currentTime = Math.max(0, (audio.currentTime || 0) - 15));
    $("fwd15Btn").onclick = () => (audio.currentTime = Math.min(audio.duration || 0, (audio.currentTime || 0) + 15));

    $("shuffleBtn").onclick = () => {
      state.shuffle = !state.shuffle;
      $("shuffleBtn").classList.toggle("active", state.shuffle);
      toast(state.shuffle ? "Shuffle on" : "Shuffle off");
    };
    $("repeatBtn").onclick = () => {
      const order = ["off", "all", "one"];
      state.repeat = order[(order.indexOf(state.repeat) + 1) % order.length];
      const btn = $("repeatBtn");
      btn.classList.toggle("active", state.repeat !== "off");
      btn.textContent = state.repeat === "one" ? "⟲1" : "⟲";
      toast(`Repeat: ${state.repeat}`);
    };

    $("speedSelect").onchange = (e) => {
      audio.playbackRate = parseFloat(e.target.value) || 1;
    };
    $("sleepTimerBtn").onclick = openSleepTimerModal;

    const savedVol = parseFloat(localStorage.getItem("baytuleman_vol"));
    if (Number.isFinite(savedVol)) {
      audio.volume = savedVol;
      $("volumeSlider").value = savedVol;
    } else {
      audio.volume = 0.9;
    }
    $("volumeSlider").oninput = (e) => {
      const v = parseFloat(e.target.value);
      audio.volume = v;
      audio.muted = v === 0;
      $("muteBtn").textContent = v === 0 ? "🔇" : v < 0.5 ? "🔉" : "🔊";
      localStorage.setItem("baytuleman_vol", String(v));
    };
    $("muteBtn").onclick = () => {
      audio.muted = !audio.muted;
      $("muteBtn").textContent = audio.muted ? "🔇" : "🔊";
    };

    $("playerFavBtn").onclick = (e) => {
      e.stopPropagation();
      toggleFavorite(state.currentTrack);
    };
    $("playerAddPlBtn").onclick = (e) => {
      e.stopPropagation();
      openAddToPlaylistModal(state.currentTrack);
    };
    $("npFavBtn").onclick = () => toggleFavorite(state.currentTrack);
    $("npAddPlBtn").onclick = () => openAddToPlaylistModal(state.currentTrack);
    const openStatusStudio = () => {
      if (state.currentTrack && state.currentTrack.id) {
        const t = Math.max(0, Math.floor(audio.currentTime || 0));
        window.location.href = `/status-studio/?trackId=${encodeURIComponent(state.currentTrack.id)}&t=${t}`;
      } else {
        window.location.href = "/status-studio/";
      }
    };
    const scBtn = $("statusClipBtn");
    if (scBtn) scBtn.onclick = openStatusStudio;
    const npScBtn = $("npStatusClipBtn");
    if (npScBtn) npScBtn.onclick = openStatusStudio;

    // Queue Drawer
    $("queueBtn").onclick = () => $("queueDrawer").classList.toggle("open");
    $("closeQueueBtn").onclick = () => $("queueDrawer").classList.remove("open");
    $("clearQueueBtn").onclick = () => {
      state.queue = state.currentTrack ? [state.currentTrack] : [];
      state.queueIndex = state.currentTrack ? 0 : -1;
      updateQueueUI();
    };

    // Expanded Now Playing Overlay
    const openNP = () => {
      $("nowPlayingOverlay").hidden = false;
      startVisualizer();
    };
    $("expandBtn").onclick = openNP;
    $("openNowPlaying").onclick = (e) => {
      if (e.target.closest("button")) return;
      openNP();
    };
    $("npCloseBtn").onclick = () => ($("nowPlayingOverlay").hidden = true);

    // Seek Bar
    const seekBar = $("seekBarTop");
    const seekToEvent = (e) => {
      if (!audio.duration) return;
      const rect = seekBar.getBoundingClientRect();
      const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      audio.currentTime = pct * audio.duration;
    };
    let seeking = false;
    seekBar.addEventListener("pointerdown", (e) => {
      seeking = true;
      seekToEvent(e);
    });
    window.addEventListener("pointermove", (e) => {
      if (seeking) seekToEvent(e);
    });
    window.addEventListener("pointerup", () => (seeking = false));

    // Audio Events
    audio.addEventListener("play", () => {
      state.isPlaying = true;
      $("playerBar").classList.add("is-playing");
      $("playPauseGlyph").textContent = "❚❚";
      $("npMedallion").classList.add("spinning");
    });
    audio.addEventListener("pause", () => {
      state.isPlaying = false;
      $("playerBar").classList.remove("is-playing");
      $("playPauseGlyph").textContent = "▶";
      $("npMedallion").classList.remove("spinning");
      persistProgress(true);
    });
    audio.addEventListener("timeupdate", () => {
      const cur = audio.currentTime || 0;
      const dur = audio.duration || 0;
      $("timeCurrent").textContent = formatTime(cur);
      $("timeDuration").textContent = formatTime(dur);
      const pct = dur ? (cur / dur) * 100 : 0;
      $("seekFill").style.width = `${pct}%`;
      $("seekThumb").style.left = `${pct}%`;
      seekBar.setAttribute("aria-valuenow", String(Math.round(pct)));
      persistProgress(false);
    });
    audio.addEventListener("progress", () => {
      if (audio.duration && audio.buffered.length) {
        const end = audio.buffered.end(audio.buffered.length - 1);
        $("seekBuffer").style.width = `${(end / audio.duration) * 100}%`;
      }
    });
    audio.addEventListener("ended", playNext);

    // Modal close
    $("modalCloseBtn").onclick = closeModal;
    $("modalBackdrop").addEventListener("click", (e) => {
      if (e.target === $("modalBackdrop")) closeModal();
    });

    // Keyboard Shortcuts
    window.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") {
        if (e.key === "Escape") e.target.blur();
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        searchInput.focus();
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === "ArrowRight" && e.shiftKey) {
        playNext();
      } else if (e.key === "ArrowLeft" && e.shiftKey) {
        playPrev();
      } else if (e.key === "ArrowRight") {
        audio.currentTime = Math.min(audio.duration || 0, (audio.currentTime || 0) + 10);
      } else if (e.key === "ArrowLeft") {
        audio.currentTime = Math.max(0, (audio.currentTime || 0) - 10);
      } else if (e.key.toLowerCase() === "m") {
        $("muteBtn").click();
      } else if (e.key.toLowerCase() === "s") {
        $("shuffleBtn").click();
      } else if (e.key.toLowerCase() === "r") {
        $("repeatBtn").click();
      } else if (e.key.toLowerCase() === "l") {
        toggleFavorite(state.currentTrack);
      } else if (e.key === "Escape") {
        closeModal();
        $("nowPlayingOverlay").hidden = true;
        $("queueDrawer").classList.remove("open");
      }
    });
  }

  function renderLiveView() {
    const st = state.liveStatus || {};
    if (st.isLive) {
      viewRoot.innerHTML = `
        <div class="live-hero-card is-on">
          <span class="on-air-pill live">Live Broadcast</span>
          <h2>${escapeHtml(st.title || "Live Bayan")}</h2>
          <p style="color:var(--text-muted);margin:0;">${escapeHtml(st.speaker || "Baytul-Eman")}</p>
          <div class="live-meta-row">
            <span class="live-meta-chip">◉ ${st.listeners || 0} listening</span>
            <span class="live-meta-chip">Started ${escapeHtml(formatDate(st.startedAt) || "just now")}</span>
          </div>
          <button class="pill-btn live-btn" id="joinLiveBtn" style="padding:12px 26px;font-size:0.95rem;">
            ${state.isListeningLive && !audio.paused ? "❚❚ Listening Live" : "▶ Listen Live"}
          </button>
        </div>
      `;
      $("joinLiveBtn").onclick = () => {
        if (state.isListeningLive && !audio.paused) audio.pause();
        else listenLive();
      };
    } else {
      viewRoot.innerHTML = `
        <div class="live-hero-card">
          <span class="on-air-pill">Off Air</span>
          <h2>No Live Broadcast Right Now</h2>
          <p style="color:var(--text-muted);max-width:460px;margin:0 auto 20px;">When a live bayan or reminder begins, it will appear right here automatically. Meanwhile, explore the library below.</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button class="pill-btn gold-btn" id="liveBrowseBtn">♫ Browse All Audio</button>
            <button class="pill-btn" id="liveAdminBtn">🎙 Admin Studio</button>
          </div>
        </div>
      `;
      $("liveBrowseBtn").onclick = () => navigate("library");
      $("liveAdminBtn").onclick = () => navigate("admin");
    }
  }

  function renderUploadView() {
    if (!state.user) {
      renderAuthGate(
        "Sign in to Upload Audio",
        "Sign in with Google to submit your audio recordings. You can upload up to 5 files initially — once verified by an admin, 5 more slots unlock."
      );
      return;
    }

    const q = state.myQuota || { limit: 5, used: 0, remaining: 5, pendingCount: 0, canUpload: true, reason: "" };
    const pct = Math.min(100, Math.round((q.used / (q.limit || 5)) * 100));
    const folderOptions = state.folders
      .map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.parentId === null ? "Baytul-Eman (General)" : f.name)}</option>`)
      .join("");

    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>Upload Audio</h2>
          <div class="sub">Share bayans, reminders, or recordings with the Baytul-Eman library</div>
        </div>
      </div>

      <div class="quota-card">
        <div class="quota-top">
          <div>
            <div style="font-weight:700;font-size:0.98rem;">Upload Allowance: ${q.remaining} of ${q.limit} remaining</div>
            <div style="font-size:0.8rem;color:var(--text-muted);margin-top:2px;">
              ${q.pendingCount ? `${q.pendingCount} pending admin verification` : "No files waiting for verification"}
              ${q.verifiedBatches ? ` · ${q.verifiedBatches} batch${q.verifiedBatches === 1 ? "" : "es"} verified` : ""}
            </div>
          </div>
          <span class="status-pill ${q.canUpload ? "approved" : "pending"}">${q.canUpload ? "Ready" : "Waiting for Verification"}</span>
        </div>
        <div class="quota-bar-bg">
          <div class="quota-bar-fill ${q.canUpload ? "" : "full"}" style="width:${pct}%;"></div>
        </div>
        <div style="font-size:0.78rem;color:var(--text-dim);">
          ${q.canUpload ? "Limit: max 5 audio files at first 24 hours. After admin verifies your batch, 5 more slots unlock automatically." : escapeHtml(q.reason)}
        </div>
      </div>

      <div class="upload-card" style="${q.canUpload ? "" : "opacity:0.65;pointer-events:none;"}">
        <h3 style="margin:0 0 14px;font-size:1.05rem;">Submit a New Recording</h3>
        <form id="userUploadForm">
          <div class="dropzone" id="uploadDropzone">
            <input type="file" id="uploadFileInput" accept=".mp3,.m4a,.wav,.ogg,.aac,.flac,.wma,audio/*" hidden />
            <div style="font-size:1.6rem;margin-bottom:6px;">↑</div>
            <div id="dropzoneLabel" style="font-weight:600;font-size:0.92rem;">Click to choose an audio file or drag &amp; drop here</div>
            <div style="font-size:0.76rem;color:var(--text-dim);margin-top:4px;">MP3, M4A, WAV, OGG, AAC, FLAC, WMA · Max 100 MB per file</div>
          </div>

          <div class="upload-grid-fields">
            <div class="form-field">
              <label for="upTitleInput">Title</label>
              <input id="upTitleInput" type="text" maxlength="120" placeholder="e.g., Importance of Dhikr" required />
            </div>
            <div class="form-field">
              <label for="upSpeakerInput">Speaker (optional)</label>
              <input id="upSpeakerInput" type="text" maxlength="100" placeholder="Speaker name" />
            </div>
            <div class="form-field">
              <label for="upCollectionSelect">Collection</label>
              <select id="upCollectionSelect" class="select-sm" style="width:100%;padding:10px 12px;border-radius:10px;">
                ${folderOptions}
              </select>
            </div>
          </div>

          <div class="form-field">
            <label for="upNotesInput">Notes (optional)</label>
            <textarea id="upNotesInput" rows="2" maxlength="400" placeholder="Any short note for the reviewer..."></textarea>
          </div>

          <div id="uploadProgressWrap" hidden style="margin-bottom:14px;">
            <div style="display:flex;justify-content:space-between;font-size:0.78rem;margin-bottom:5px;">
              <span>Uploading...</span>
              <span id="uploadProgressPct">0%</span>
            </div>
            <div class="quota-bar-bg"><div class="quota-bar-fill" id="uploadProgressFill" style="width:0%;"></div></div>
          </div>

          <button type="submit" class="pill-btn gold-btn" id="uploadSubmitBtn" ${q.canUpload ? "" : "disabled"}>↑ Upload for Verification</button>
        </form>
      </div>

      <div class="section-head">
        <div>
          <h2>My Submissions</h2>
          <div class="sub">${state.myUploads.length} uploaded file${state.myUploads.length === 1 ? "" : "s"}</div>
        </div>
      </div>
      ${
        state.myUploads.length
          ? state.myUploads
              .map(
                (u) => `
              <div class="upload-item-card">
                <div class="upload-item-head">
                  <div>
                    <div style="font-weight:700;font-size:0.94rem;">${escapeHtml(u.title)}</div>
                    <div style="font-size:0.78rem;color:var(--text-dim);margin-top:2px;">
                      ${escapeHtml(u.filename)} · ${escapeHtml(u.collection)} · ${formatBytes(u.sizeBytes)} · ${escapeHtml(formatDate(u.createdAt))}
                    </div>
                  </div>
                  <span class="status-pill ${escapeHtml(u.status)}">${escapeHtml(u.status === "pending" ? "Pending Review" : u.status)}</span>
                </div>
                ${u.adminNote ? `<div style="font-size:0.8rem;color:var(--text-muted);margin-top:8px;">Reviewer note: ${escapeHtml(u.adminNote)}</div>` : ""}
              </div>
            `
              )
              .join("")
          : `<div class="empty-state" style="padding:32px 20px;"><p style="margin:0;">You haven't uploaded any audio files yet.</p></div>`
      }
    `;

    if (!q.canUpload) return;

    let selectedFile = null;
    const dz = $("uploadDropzone");
    const fi = $("uploadFileInput");
    const label = $("dropzoneLabel");
    const setFile = (file) => {
      if (!file) return;
      selectedFile = file;
      label.textContent = `${file.name} (${formatBytes(file.size)})`;
      if (!$("upTitleInput").value.trim()) {
        $("upTitleInput").value = file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
      }
    };
    dz.onclick = () => fi.click();
    fi.onchange = () => setFile(fi.files?.[0]);
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      setFile(e.dataTransfer?.files?.[0]);
    });

    $("userUploadForm").onsubmit = (e) => {
      e.preventDefault();
      if (!selectedFile) {
        toast("Please select an audio file first.", "err");
        return;
      }
      if (selectedFile.size > 100 * 1024 * 1024) {
        toast("File is larger than 100 MB.", "err");
        return;
      }
      const btn = $("uploadSubmitBtn");
      const wrap = $("uploadProgressWrap");
      const fill = $("uploadProgressFill");
      const pctEl = $("uploadProgressPct");
      btn.disabled = true;
      wrap.hidden = false;

      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/uploads", true);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Content-Type", selectedFile.type || "audio/mpeg");
      xhr.setRequestHeader("X-Upload-Filename", encodeURIComponent(selectedFile.name));
      xhr.setRequestHeader("X-Upload-Title", encodeURIComponent($("upTitleInput").value.trim()));
      xhr.setRequestHeader("X-Upload-Speaker", encodeURIComponent($("upSpeakerInput").value.trim()));
      xhr.setRequestHeader("X-Upload-Folder-Id", encodeURIComponent($("upCollectionSelect").value));
      xhr.setRequestHeader("X-Upload-Notes", encodeURIComponent($("upNotesInput").value.trim()));

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const p = Math.round((ev.loaded / ev.total) * 100);
          fill.style.width = `${p}%`;
          pctEl.textContent = `${p}%`;
        }
      };
      xhr.onload = async () => {
        btn.disabled = false;
        let data = {};
        try {
          data = JSON.parse(xhr.responseText || "{}");
        } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) {
          toast("Uploaded! Pending admin verification.", "ok");
          await loadMyUploads();
          renderUploadView();
        } else {
          toast(data.error || "Upload failed.", "err");
          wrap.hidden = true;
        }
      };
      xhr.onerror = () => {
        btn.disabled = false;
        wrap.hidden = true;
        toast("Network error during upload.", "err");
      };
      xhr.send(selectedFile);
    };
  }

  function renderAdminView() {
    if (!state.admin) {
      viewRoot.innerHTML = `
        <div class="admin-login-card">
          <div class="eyebrow">✦ Broadcaster Access</div>
          <h2>Admin Login</h2>
          <p>Sign in with your administrator credentials to manage live broadcasts, verify audio uploads, and check storage alerts.</p>
          <form id="adminLoginForm">
            <div class="form-field">
              <label for="adminUserInput">Username</label>
              <input id="adminUserInput" type="text" autocomplete="username" placeholder="Enter username" required autofocus />
            </div>
            <div class="form-field">
              <label for="adminPassInput">Password</label>
              <input id="adminPassInput" type="password" autocomplete="current-password" placeholder="Enter password" required />
            </div>
            <button type="submit" class="pill-btn gold-btn" style="width:100%;padding:11px;margin-top:6px;">Sign In as Admin</button>
          </form>
        </div>
      `;
      $("adminLoginForm").onsubmit = async (e) => {
        e.preventDefault();
        const username = $("adminUserInput").value.trim();
        const password = $("adminPassInput").value;
        try {
          const data = await api("/api/admin/login", {
            method: "POST",
            body: JSON.stringify({ username, password }),
          });
          state.admin = { username: data.username };
          await Promise.all([loadAdminUploads(), loadAdminNotifications()]);
          updateAdminNavUI();
          toast(`Welcome, ${data.username}! Admin Studio ready.`, "ok");
          renderAdminView();
        } catch (err) {
          toast(err.message || "Invalid username or password.", "err");
        }
      };
      return;
    }

    const b = state.broadcast;
    const st = state.liveStatus || {};
    const storage = state.adminStorage;
    const lowBanner =
      storage && storage.isLow
        ? `<div class="alert-card low_space unread" style="margin-bottom:16px;">
            <strong style="color:#ff9aa1;">⚠ Low Storage Space Alert — ${storage.freeGb.toFixed(2)} GB Remaining</strong>
            <div style="font-size:0.82rem;color:var(--text-muted);margin-top:3px;">
              Free space is below 1 GB (${storage.freeGb.toFixed(2)} GB left of ${storage.limitGb.toFixed(2)} GB). Free up space before approving more uploads.
            </div>
          </div>`
        : "";

    let tabBody = "";
    if (state.adminTab === "studio") {
      tabBody = `
        <div class="studio-grid">
          <div class="studio-card">
            <h3>Broadcast Settings</h3>
            <div class="form-field">
              <label for="studioTitleInput">Session Title</label>
              <input id="studioTitleInput" type="text" maxlength="120" placeholder="e.g., Live Jumu'ah Bayan" value="${escapeHtml(st.title || "Live Bayan")}" ${b.active ? "disabled" : ""} />
            </div>
            <div class="form-field">
              <label for="studioSpeakerInput">Speaker / Host</label>
              <input id="studioSpeakerInput" type="text" maxlength="100" placeholder="e.g., Baytul-Eman" value="${escapeHtml(st.speaker || "Baytul-Eman")}" ${b.active ? "disabled" : ""} />
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
              ${
                b.active
                  ? `<button class="pill-btn danger-btn" id="stopLiveBtn" style="flex:1;padding:11px;">⏹ End Broadcast</button>
                     <button class="pill-btn" id="muteMicBtn" style="padding:11px 16px;">${b.muted ? "🔇 Unmute Mic" : "🎙 Mute Mic"}</button>`
                  : `<button class="pill-btn live-btn" id="goLiveBtn" style="flex:1;padding:12px;">🎙 Go Live from Microphone</button>`
              }
            </div>
            <p style="font-size:0.78rem;color:var(--text-dim);margin:14px 0 0;line-height:1.5;">
              Your browser will ask for microphone permission. Keep this tab open while broadcasting — listeners can join immediately from <strong>Discover</strong> or <strong>Live Now</strong>.
            </p>
          </div>

          <div class="studio-card">
            <h3>Microphone Monitor</h3>
            <canvas id="micCanvas" class="mic-canvas" width="520" height="112"></canvas>
            <div class="studio-stats">
              <div class="studio-stat">
                <strong id="studioElapsed">${b.active ? formatTime((Date.now() - b.startedMs) / 1000) : "0:00"}</strong>
                <span>Duration</span>
              </div>
              <div class="studio-stat">
                <strong id="studioListeners">${st.listeners || 0}</strong>
                <span>Listeners</span>
              </div>
              <div class="studio-stat">
                <strong id="studioBytes">${formatBytes(b.bytesSent)}</strong>
                <span>Streamed</span>
              </div>
            </div>
          </div>
        </div>
      `;
    } else if (state.adminTab === "uploads") {
      tabBody = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
          <div style="font-size:0.84rem;color:var(--text-muted);">
            Storage destination: <strong>${state.adminDriveUploadReady ? "Google Drive Cloud (connected)" : "Local staging (add GOOGLE_CLIENT_SECRET + GOOGLE_DRIVE_REFRESH_TOKEN in .env for direct Drive uploads)"}</strong>
          </div>
          <button class="pill-btn" id="refreshAdminUploadsBtn">↻ Refresh Queue</button>
        </div>
        ${
          state.adminUploads.length
            ? state.adminUploads
                .map(
                  (u) => `
                <div class="upload-item-card">
                  <div class="upload-item-head">
                    <div>
                      <div style="font-weight:700;font-size:0.96rem;">${escapeHtml(u.title)}</div>
                      <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                        By <strong>${escapeHtml(u.userName)}</strong> (${escapeHtml(u.userEmail)}) · ${escapeHtml(u.collection)} · ${formatBytes(u.sizeBytes)} · ${escapeHtml(u.ext.toUpperCase())}
                      </div>
                      <div style="font-size:0.74rem;color:var(--text-dim);margin-top:2px;">
                        File: ${escapeHtml(u.filename)} · User batch: ${u.userQuota?.used || 0}/${u.userQuota?.limit || 5} used (${u.userQuota?.pendingCount || 0} pending)
                      </div>
                      ${u.notes ? `<div style="font-size:0.8rem;color:var(--text-muted);margin-top:6px;">User note: ${escapeHtml(u.notes)}</div>` : ""}
                    </div>
                    <span class="status-pill ${escapeHtml(u.status)}">${escapeHtml(u.status)}</span>
                  </div>
                  ${u.status !== "rejected" && u.storageMode === "staging" ? `<audio controls controlsList="nodownload" preload="none" class="upload-preview-audio" src="/api/admin/uploads/preview/${u.id}"></audio>` : ""}
                  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                    ${
                      u.status === "pending"
                        ? `<button class="pill-btn emerald-btn" data-approve-id="${u.id}">✓ Approve &amp; Publish</button>
                           <button class="pill-btn danger-btn" data-reject-id="${u.id}">✗ Reject</button>`
                        : ""
                    }
                    ${
                      u.userQuota && !u.userQuota.canUpload
                        ? `<button class="pill-btn gold-btn" data-unlock-uid="${u.userId}">🔓 Unlock Next 5 for ${escapeHtml(u.userName.split(" ")[0])}</button>`
                        : ""
                    }
                  </div>
                </div>
              `
                )
                .join("")
            : `<div class="empty-state" style="padding:36px 20px;"><h3>No uploads yet</h3><p style="margin:0;">When users upload audio files, they will appear here for your verification.</p></div>`
        }
      `;
    } else {
      const s = storage || { limitGb: 0, usedGb: 0, freeGb: 0, isLow: false, source: "local", driveUploadReady: false };
      const usedPct = s.limitGb > 0 ? Math.min(100, Math.round((s.usedGb / s.limitGb) * 100)) : 0;
      tabBody = `
        <div class="quota-card">
          <div class="quota-top">
            <div>
              <div style="font-weight:700;font-size:1rem;">Storage Health (${s.source === "drive" ? "Google Drive" : "Server Disk"})</div>
              <div style="font-size:0.8rem;color:var(--text-muted);margin-top:2px;">
                ${s.usedGb.toFixed(2)} GB used of ${s.limitGb.toFixed(2)} GB · <strong>${s.freeGb.toFixed(2)} GB free</strong> (alert threshold: 1.00 GB)
              </div>
            </div>
            <button class="pill-btn" id="checkStorageNowBtn">↻ Check Storage Now</button>
          </div>
          <div class="quota-bar-bg">
            <div class="quota-bar-fill ${s.isLow ? "low" : ""}" style="width:${usedPct}%;"></div>
          </div>
          <div style="font-size:0.76rem;color:var(--text-dim);">
            ${
              s.driveUploadReady
                ? "Connected directly to Google Drive storage quota API. Approved uploads automatically save into your Drive folders."
                : s.hasClientSecret
                  ? "Click below to authorize <strong>aaquibdata@gmail.com</strong> once — approved uploads will automatically save into your Google Drive folder and monitor real Drive free space (&lt; 1 GB alerts)."
                  : "Add <code>GOOGLE_CLIENT_SECRET</code> to <code>.env</code> to enable 1-click Google Drive upload connection."
            }
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
            ${
              s.driveUploadReady
                ? `<span class="status-pill approved" style="padding:7px 14px;">✓ Drive Upload Connected</span>
                   <button class="pill-btn danger-btn" id="disconnectDriveBtn">Disconnect</button>`
                : s.hasClientSecret
                  ? `<a class="pill-btn gold-btn" href="/api/admin/drive/connect">Connect Google Drive Uploads</a>`
                  : ""
            }
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h3 style="margin:0;font-size:1.05rem;">Notifications (${state.adminUnreadCount} unread)</h3>
          ${state.adminUnreadCount > 0 ? `<button class="text-btn" id="markAlertsReadBtn">Mark All Read</button>` : ""}
        </div>
        ${
          state.adminNotifications.length
            ? state.adminNotifications
                .map(
                  (n) => `
                <div class="alert-card ${escapeHtml(n.type)} ${n.isRead ? "" : "unread"}">
                  <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
                    <strong style="font-size:0.9rem;">${n.type === "low_space" ? "⚠ " : "↑ "}${escapeHtml(n.title)}</strong>
                    <span style="font-size:0.72rem;color:var(--text-dim);white-space:nowrap;">${escapeHtml(formatDate(n.createdAt))}</span>
                  </div>
                  <div style="font-size:0.82rem;color:var(--text-muted);margin-top:4px;line-height:1.45;">${escapeHtml(n.message)}</div>
                </div>
              `
                )
                .join("")
            : `<div class="empty-state" style="padding:32px 20px;"><p style="margin:0;">No notifications yet. Low-storage warnings (&lt; 1 GB) and new upload alerts appear here.</p></div>`
        }
      `;
    }

    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>Admin Studio</h2>
          <div class="sub">Signed in as <strong>${escapeHtml(state.admin.username)}</strong></div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="on-air-pill ${b.active ? "live" : ""}">${b.active ? "On Air" : "Off Air"}</span>
          <button class="pill-btn danger-btn" id="adminLogoutBtn">Sign Out</button>
        </div>
      </div>

      ${lowBanner}

      <div class="studio-tabs">
        <button class="studio-tab ${state.adminTab === "studio" ? "active" : ""}" data-admin-tab="studio">🎙 Live Studio</button>
        <button class="studio-tab ${state.adminTab === "uploads" ? "active" : ""}" data-admin-tab="uploads">
          ↑ Uploads Queue
          ${state.adminPendingCount ? `<span class="tab-badge">${state.adminPendingCount}</span>` : ""}
        </button>
        <button class="studio-tab ${state.adminTab === "alerts" ? "active" : ""}" data-admin-tab="alerts">
          Alerts &amp; Storage
          ${state.adminUnreadCount ? `<span class="tab-badge alert">${state.adminUnreadCount}</span>` : ""}
        </button>
      </div>

      ${tabBody}
    `;

    viewRoot.querySelectorAll("[data-admin-tab]").forEach((btn) => {
      btn.onclick = () => {
        state.adminTab = btn.dataset.adminTab;
        renderAdminView();
      };
    });

    $("adminLogoutBtn").onclick = async () => {
      if (state.broadcast.active) await stopLiveBroadcast();
      await api("/api/admin/logout", { method: "POST" });
      state.admin = null;
      state.adminPendingCount = 0;
      state.adminUnreadCount = 0;
      updateAdminNavUI();
      toast("Admin signed out.");
      renderAdminView();
    };

    const goBtn = $("goLiveBtn");
    if (goBtn) goBtn.onclick = startLiveBroadcast;
    const stopBtn = $("stopLiveBtn");
    if (stopBtn) stopBtn.onclick = stopLiveBroadcast;
    const muteBtn = $("muteMicBtn");
    if (muteBtn) {
      muteBtn.onclick = () => {
        const bState = state.broadcast;
        bState.muted = !bState.muted;
        if (bState.mediaStream) {
          bState.mediaStream.getAudioTracks().forEach((t) => (t.enabled = !bState.muted));
        }
        muteBtn.textContent = bState.muted ? "🔇 Unmute Mic" : "🎙 Mute Mic";
        toast(bState.muted ? "Microphone muted" : "Microphone unmuted");
      };
    }

    const refUpBtn = $("refreshAdminUploadsBtn");
    if (refUpBtn) {
      refUpBtn.onclick = async () => {
        await Promise.all([loadAdminUploads(), loadAdminNotifications()]);
        updateAdminNavUI();
        renderAdminView();
      };
    }
    viewRoot.querySelectorAll("[data-approve-id]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.approveId;
        btn.disabled = true;
        try {
          const res = await api(`/api/admin/uploads/${id}/review`, {
            method: "POST",
            body: JSON.stringify({ action: "approve" }),
          });
          await Promise.all([loadAdminUploads(), loadAdminNotifications(), loadLibrary(), loadConfig()]);
          updateAdminNavUI();
          toast(
            res.unlockedNextBatch
              ? "Approved & published! User's next 5 upload slots are now unlocked."
              : "Approved & published to library!",
            "ok"
          );
          renderAdminView();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, "err");
        }
      };
    });
    viewRoot.querySelectorAll("[data-reject-id]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.rejectId;
        const note = prompt("Optional reason for rejecting this upload:") || "";
        try {
          await api(`/api/admin/uploads/${id}/review`, {
            method: "POST",
            body: JSON.stringify({ action: "reject", note }),
          });
          await Promise.all([loadAdminUploads(), loadAdminNotifications()]);
          updateAdminNavUI();
          toast("Upload rejected and staged file removed.");
          renderAdminView();
        } catch (err) {
          toast(err.message, "err");
        }
      };
    });
    viewRoot.querySelectorAll("[data-unlock-uid]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/admin/uploads/unlock/${btn.dataset.unlockUid}`, { method: "POST" });
          await loadAdminUploads();
          toast("Unlocked next 5 uploads for this user!", "ok");
          renderAdminView();
        } catch (err) {
          toast(err.message, "err");
        }
      };
    });
    const chkSt = $("checkStorageNowBtn");
    if (chkSt) {
      chkSt.onclick = async () => {
        await api("/api/admin/storage/check", { method: "POST" });
        await loadAdminNotifications();
        updateAdminNavUI();
        renderAdminView();
        toast("Storage status refreshed.", "ok");
      };
    }
    const markRead = $("markAlertsReadBtn");
    if (markRead) {
      markRead.onclick = async () => {
        await api("/api/admin/notifications/read", { method: "POST" });
        await loadAdminNotifications();
        updateAdminNavUI();
        renderAdminView();
        toast("All alerts marked read.");
      };
    }
    const discDrive = $("disconnectDriveBtn");
    if (discDrive) {
      discDrive.onclick = async () => {
        if (!confirm("Disconnect Google Drive upload access?")) return;
        await api("/api/admin/drive/disconnect", { method: "POST" });
        await Promise.all([loadAdminNotifications(), loadAdminUploads()]);
        updateAdminNavUI();
        renderAdminView();
        toast("Drive upload access disconnected.");
      };
    }
  }

  // ------------------------------------------------------------------ Boot
  async function boot() {
    bindGlobalEvents();
    updateQueueUI();
    window.addEventListener("beforeunload", () => {
      if (state.broadcast.active) {
        navigator.sendBeacon("/api/admin/live/stop");
      }
    });
    try {
      await Promise.all([loadConfig(), loadMe(), loadAdminMe(), loadLibrary(), loadLiveStatus()]);
      const qp = new URLSearchParams(window.location.search);
      if (qp.get("admin_drive") === "connected") {
        window.history.replaceState({}, "", "/");
        state.view = "admin";
        state.adminTab = "alerts";
        toast("Google Drive uploads & storage monitoring connected!", "ok");
      } else if (qp.get("admin_drive") === "error") {
        const msg = qp.get("msg") || "Authorization failed";
        window.history.replaceState({}, "", "/");
        state.view = "admin";
        state.adminTab = "alerts";
        toast(`Could not connect Drive: ${msg}`, "err");
      }
      renderView();
      setInterval(loadLiveStatus, 5000);
    } catch (err) {
      viewRoot.innerHTML = `<div class="empty-state"><h3>Unable to load app</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  boot();
})();
