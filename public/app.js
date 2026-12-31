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
    const hasKey = state.config.hasApiKey;
    const dot = $("setupStatusDot");
    const lbl = $("setupStatusLabel");
    if (hasKey && state.config.syncStatus === "synced") {
      dot.classList.add("ok");
      lbl.textContent = "Connected";
      lbl.classList.add("ok");
    } else if (hasKey) {
      dot.classList.add("ok");
      lbl.textContent = "Sync Ready";
      lbl.classList.add("ok");
    } else {
      dot.classList.remove("ok");
      lbl.textContent = "Setup";
      lbl.classList.remove("ok");
    }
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

  function openSignInModal(reason = "create personal playlists and sync your listening progress") {
    const hasClientId = state.config && state.config.hasGoogleClientId;
    if (hasClientId) {
      openModal(`
        <h3>Sign in with Google</h3>
        <p>Sign in to ${escapeHtml(reason)}. Your profile and playlists are securely saved in SQLite.</p>
        <div class="google-btn-host" id="googleSignInButtonHost"></div>
        <p style="font-size:0.76rem;color:var(--text-dim);text-align:center;margin-bottom:0;">
          Browsing and playing audio does not require login.
        </p>
      `);
      mountGoogleButton("googleSignInButtonHost");
    } else {
      openModal(`
        <h3>Enable Google Sign-In</h3>
        <p>To let listeners sign in with Google and save playlists in SQLite, add your <code>GOOGLE_CLIENT_ID</code> to <code>.env</code> and restart the server.</p>
        <ol class="step-list" style="margin-bottom:16px;">
          <li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Google Cloud Credentials</a></li>
          <li>Create an <strong>OAuth 2.0 Client ID</strong> (Web application)</li>
          <li>Add <code>${escapeHtml(window.location.origin)}</code> to <strong>Authorized JavaScript origins</strong></li>
          <li>Copy the Client ID into <code>GOOGLE_CLIENT_ID=</code> in <code>.env</code></li>
        </ol>
        <div class="modal-actions">
          <button class="pill-btn" id="closeModalTemp">Close</button>
          <button class="pill-btn gold-btn" id="goToSetupFromModal">Open Drive Setup</button>
        </div>
      `);
      $("closeModalTemp").onclick = closeModal;
      $("goToSetupFromModal").onclick = () => {
        closeModal();
        navigate("setup");
      };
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
      <p style="font-size:0.84rem;">You have <strong>${state.playlists.length}</strong> playlists and <strong>${state.favorites.length}</strong> favorites saved in SQLite.</p>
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

  // ------------------------------------------------------------------ Drive Sync
  async function triggerDriveSync() {
    if (!state.config?.hasApiKey) {
      navigate("setup");
      toast("Add GOOGLE_DRIVE_API_KEY in .env first to sync all files.", "info");
      return;
    }
    const btn = $("syncBtn");
    btn.classList.add("spinning");
    btn.disabled = true;
    try {
      const res = await api("/api/drive/sync", { method: "POST" });
      await Promise.all([loadConfig(), loadLibrary()]);
      toast(`Synced ${res.mp3Count} MP3 & ${res.wmaCount} WMA files from ${res.folderCount} folders!`, "ok");
      renderView();
    } catch (err) {
      toast(err.message, "err");
    } finally {
      btn.classList.remove("spinning");
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------ Audio Playback Engine
  function playTrack(track, queueList = null) {
    if (!track) return;

    if (!track.isPlayable) {
      openModal(`
        <h3>WMA Audio File</h3>
        <p><strong>${escapeHtml(track.title)}</strong> is in <code>.wma</code> format, which web browsers cannot play natively.</p>
        <p style="font-size:0.83rem;">You can download it directly or open it in Google Drive right now. (Tip: converting <code>.wma</code> files to <code>.mp3</code> lets everyone stream them in-browser.)</p>
        <div class="modal-actions">
          <button class="pill-btn" id="wmaClose">Close</button>
          <a class="pill-btn" href="${escapeHtml(track.webViewLink)}" target="_blank" rel="noopener">↗ Open in Drive</a>
          <a class="pill-btn gold-btn" href="${escapeHtml(track.downloadUrl)}" target="_blank" rel="noopener">↓ Download WMA</a>
        </div>
      `);
      $("wmaClose").onclick = closeModal;
      return;
    }

    if (!track.streamUrl) {
      toast("Add GOOGLE_DRIVE_API_KEY to .env to enable audio streaming.", "err");
      navigate("setup");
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

    state.currentTrack = track;
    audio.src = track.streamUrl;
    audio.playbackRate = parseFloat($("speedSelect").value) || 1;
    audio.play().catch((err) => {
      console.warn("Playback error:", err);
      toast("Could not start stream. Check Drive API key & folder sharing.", "err");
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
      else toast("No playable MP3 tracks synced yet.", "info");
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
    $("playerSub").textContent = t ? `${t.folderPath} · ${t.ext.toUpperCase()} · ${formatBytes(t.sizeBytes)}` : "Google Drive · byans collection";
    $("npTitle").textContent = t ? t.title : "Select a bayan to play";
    $("npFolder").textContent = t ? t.folderPath : "byans";
    $("npMeta").textContent = t ? `${t.ext.toUpperCase()} · ${formatBytes(t.sizeBytes)}${t.modifiedTime ? ` · ${formatDate(t.modifiedTime)}` : ""}` : "—";
    const dl = $("npDownloadLink");
    const dr = $("npDriveLink");
    if (t) {
      dl.href = t.downloadUrl;
      dr.href = t.webViewLink;
      dl.hidden = false;
      dr.hidden = false;
    } else {
      dl.hidden = true;
      dr.hidden = true;
    }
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
            <div class="queue-item-sub">${escapeHtml(t.folderPath)}</div>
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
      artist: track.folderPath,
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

  // Smooth audio-reactive visualizer (zero CORS errors on direct Drive streams)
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
      out = out.filter((t) => `${t.title} ${t.name} ${t.folderPath}`.toLowerCase().includes(q));
    }

    if (state.sortBy === "newest") out.sort((a, b) => (b.modifiedTime || "").localeCompare(a.modifiedTime || ""));
    else if (state.sortBy === "size") out.sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
    else if (state.sortBy === "folder") out.sort((a, b) => `${a.folderPath} ${a.title}`.localeCompare(`${b.folderPath} ${b.title}`));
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
    renderView();
  }

  function renderSidebarFolders() {
    const list = $("sidebarFoldersList");
    const folders = state.folders.filter((f) => f.parentId !== null);
    list.innerHTML = folders
      .map(
        (f) => `
        <button class="folder-link ${f.depth > 1 ? "nested" : ""} ${state.view === "folder" && state.activeFolderId === f.id ? "active" : ""}" data-folder-id="${escapeHtml(f.id)}" title="${escapeHtml(f.path)}">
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
        renderTrackCollectionView("All Audio", "Every audio file synced from your Google Drive byans folder", filterTracks(state.tracks), true);
        break;
      case "collections":
        renderCollections();
        break;
      case "folder": {
        const folder = state.folders.find((f) => f.id === state.activeFolderId);
        const ids = folder ? getDescendantFolderIds(folder.id) : new Set();
        const tracks = filterTracks(state.tracks.filter((t) => ids.has(t.folderId)));
        renderTrackCollectionView(
          folder ? folder.name : "Folder",
          folder ? folder.path : "",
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
      case "setup":
        renderSetup();
        break;
      default:
        renderDiscover();
    }
  }

  function renderSetupBanner() {
    if (state.config?.hasApiKey && state.config?.syncStatus === "synced") return "";
    if (state.config?.hasApiKey) {
      return `
        <div class="banner">
          <div class="banner-info">
            <span class="banner-icon">↻</span>
            <div>
              <h4>API Key Connected — Ready to Sync All 151 Audio Files!</h4>
              <p>Click <strong>Sync Drive</strong> to pull all 130 MP3 and 21 WMA records from your <strong>byans</strong> folder into SQLite.</p>
            </div>
          </div>
          <button class="pill-btn emerald-btn" data-action="sync">Sync Now</button>
        </div>
      `;
    }
    return `
      <div class="banner">
        <div class="banner-info">
          <span class="banner-icon">⚡</span>
          <div>
            <h4>Connect Your Google Drive API Key to Stream All 130+ MP3s</h4>
            <p>Your <strong>byans</strong> folder (7 subfolders) is already linked! Add your free <code>GOOGLE_DRIVE_API_KEY</code> in <code>.env</code> and click Sync to load every track.</p>
          </div>
        </div>
        <button class="pill-btn gold-btn" data-action="go-setup">Open Setup Guide</button>
      </div>
    `;
  }

  function bindBannerActions() {
    viewRoot.querySelectorAll("[data-action='sync']").forEach((b) => (b.onclick = triggerDriveSync));
    viewRoot.querySelectorAll("[data-action='go-setup']").forEach((b) => (b.onclick = () => navigate("setup")));
  }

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
              <div class="col-path">${escapeHtml(f.depth > 1 ? f.path : "Google Drive Collection")}</div>
            </div>
            <div class="col-foot">
              <span>${f.totalCount ? `${f.totalCount} audio file${f.totalCount === 1 ? "" : "s"}` : "Sync to list tracks"}</span>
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
          toast("Sync Google Drive first to load tracks in this folder.", "info");
          navigate("folder", { folderId: btn.dataset.playFolder });
        }
      });
    });
  }

  function renderDiscover() {
    const counts = state.config?.counts || {};
    const topFolders = state.folders.filter((f) => f.depth === 1);
    const featured = state.tracks.slice(0, 12);

    viewRoot.innerHTML = `
      <section class="hero">
        <div class="hero-inner">
          <div class="hero-copy">
            <div class="eyebrow">✦ Google Drive Library · byans</div>
            <h1>Baytul-Eman</h1>
            <div class="hero-tagline">Life for souls</div>
            <p>Stream spiritual bayans and reflections straight from Google Drive. Effortless playback with sleep timer, speed control, and Google Sign-In playlists saved in SQLite.</p>
            <div class="hero-btns">
              <button class="pill-btn gold-btn" id="heroPlayBtn">▶ Start Listening</button>
              <button class="pill-btn" id="heroCreatePlBtn">＋ Create Playlist</button>
              <a class="pill-btn" href="${escapeHtml(state.config?.driveFolderUrl || "#")}" target="_blank" rel="noopener">↗ Open Drive Folder</a>
            </div>
          </div>
          <div class="hero-stats">
            <div class="stat-tile">
              <div class="stat-num">${counts.tracks || state.tracks.length}</div>
              <div class="stat-lbl">Synced Audio</div>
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

      ${renderSetupBanner()}

      <div class="section-head">
        <div>
          <h2>Collections</h2>
          <div class="sub">Folders inside <strong>byans</strong> on Google Drive</div>
        </div>
        <button class="text-btn" id="seeAllCols">View All Folders →</button>
      </div>
      ${renderCollectionCards(topFolders)}

      <div class="section-head">
        <div>
          <h2>Quick Play</h2>
          <div class="sub">${featured.length > 1 ? "Highlights from your synced library" : "Pre-linked root audio — click Sync Drive to load all 130+ MP3s"}</div>
        </div>
        <button class="text-btn" id="seeAllTracks">Browse All Audio →</button>
      </div>
      ${renderTrackList(featured)}
    `;

    bindBannerActions();
    bindCollectionCards();
    bindTrackRows(featured);
    $("heroPlayBtn").onclick = () => {
      const first = state.tracks.find((t) => t.isPlayable);
      if (first) playTrack(first, state.tracks);
      else navigate("setup");
    };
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
          <div class="sub">${folders.length} folders discovered inside <strong>byans</strong></div>
        </div>
        <button class="pill-btn" data-action="sync">↻ Refresh from Drive</button>
      </div>
      ${renderSetupBanner()}
      ${renderCollectionCards(folders)}
    `;
    bindBannerActions();
    bindCollectionCards();
  }

  function renderTrackToolbar(trackCount) {
    return `
      <div class="toolbar">
        <div class="chip-row">
          <button class="chip ${state.formatFilter === "all" ? "active" : ""}" data-fmt="all">All (${trackCount})</button>
          <button class="chip ${state.formatFilter === "mp3" ? "active" : ""}" data-fmt="mp3">MP3 Playable</button>
          <button class="chip ${state.formatFilter === "wma" ? "active" : ""}" data-fmt="wma">WMA Download</button>
        </div>
        <select class="select-sm" id="sortSelect" aria-label="Sort tracks">
          <option value="name" ${state.sortBy === "name" ? "selected" : ""}>Sort: Title (A–Z)</option>
          <option value="folder" ${state.sortBy === "folder" ? "selected" : ""}>Sort: Folder</option>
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
          <p>${state.config?.hasApiKey ? "Try clearing your search or clicking Sync Drive to fetch all files." : "Connect your Google Drive API Key in Drive Setup to sync and stream all 130+ MP3 files."}</p>
          <button class="pill-btn gold-btn" data-action="${state.config?.hasApiKey ? "sync" : "go-setup"}">${state.config?.hasApiKey ? "↻ Sync Drive" : "Open Setup Guide"}</button>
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
            <div class="track-row ${isPlaying ? "playing" : ""} ${t.isPlayable ? "" : "wma-row"}" data-track-id="${escapeHtml(t.id)}">
              <div class="tr-idx" data-play-idx="${idx}" title="${t.isPlayable ? "Play" : "WMA Download"}">
                ${isPlaying ? "♫" : t.isPlayable ? idx + 1 : "↓"}
              </div>
              <div class="tr-main" data-play-idx="${idx}">
                <div class="tr-title">${escapeHtml(t.title)}</div>
                <div class="tr-sub">${escapeHtml(t.name)}${resumeTag}</div>
              </div>
              <div class="tr-folder" title="${escapeHtml(t.folderPath)}">${escapeHtml(t.folderPath.split(" / ").pop())}</div>
              <div><span class="fmt-pill ${t.isPlayable ? "" : "wma"}">${escapeHtml(t.ext)}</span></div>
              <div class="tr-size">${formatBytes(t.sizeBytes)}</div>
              <div class="tr-actions">
                <button class="icon-btn ${t.isFavorite ? "fav-on" : ""}" data-fav-idx="${idx}" title="Favorite">${t.isFavorite ? "♥" : "♡"}</button>
                <button class="icon-btn" data-pl-idx="${idx}" title="Add to playlist">＋</button>
                ${
                  opts.onRemoveLabel
                    ? `<button class="icon-btn" data-rm-idx="${idx}" title="${escapeHtml(opts.onRemoveLabel)}" style="color:var(--danger);">×</button>`
                    : `<a class="icon-btn" href="${escapeHtml(t.downloadUrl)}" target="_blank" rel="noopener" title="Download">↓</a>`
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
          ${folder ? `<a class="pill-btn" href="https://drive.google.com/drive/folders/${escapeHtml(folder.id)}" target="_blank" rel="noopener">↗ Open in Drive</a>` : ""}
        </div>
      </div>
      ${renderSetupBanner()}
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
        "Log in with your Google account to create custom playlists, save favorites, and keep everything synced in SQLite."
      );
      return;
    }
    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>My Playlists</h2>
          <div class="sub">Saved privately in SQLite for ${escapeHtml(state.user.email)}</div>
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

  function renderSetup() {
    const cfg = state.config || {};
    const counts = cfg.counts || {};
    const origin = window.location.origin;
    const envSnippet = `GOOGLE_DRIVE_FOLDER_ID=${cfg.driveFolderId || "1h8mV4z1P4g6dpgitqcvyN5pS9NZGwT2o"}
GOOGLE_DRIVE_API_KEY=PASTE_YOUR_API_KEY_HERE
GOOGLE_CLIENT_ID=PASTE_YOUR_OAUTH_CLIENT_ID_HERE
STREAM_MODE=${cfg.streamMode || "proxy"}`;
    const archives = cfg.archives || [];

    viewRoot.innerHTML = `
      <div class="section-head" style="margin-top:0;">
        <div>
          <h2>Google Drive &amp; Sign-In Setup</h2>
          <div class="sub">Your <strong>byans</strong> folder is already linked and publicly shared. Complete the two keys below to unlock everything.</div>
        </div>
        <button class="pill-btn emerald-btn" data-action="sync">↻ Sync All Files Now</button>
      </div>

      <div class="setup-grid">
        <div class="setup-card">
          <h3>Connection Status</h3>
          <div class="check-list">
            <div class="check-item">
              <span class="check-badge ok">✓</span>
              <div><strong>Drive Folder Linked:</strong> <code>${escapeHtml(cfg.rootName || "byans")}</code><br><span style="color:var(--text-dim);font-size:0.76rem;">ID: ${escapeHtml(cfg.driveFolderId)}</span></div>
            </div>
            <div class="check-item">
              <span class="check-badge ${cfg.hasApiKey ? "ok" : ""}">${cfg.hasApiKey ? "✓" : "!"}</span>
              <div><strong>Google Drive API Key:</strong> ${cfg.hasApiKey ? "Configured ✓" : "Missing — add <code>GOOGLE_DRIVE_API_KEY</code> to <code>.env</code>"}</div>
            </div>
            <div class="check-item">
              <span class="check-badge ${cfg.hasGoogleClientId ? "ok" : ""}">${cfg.hasGoogleClientId ? "✓" : "!"}</span>
              <div><strong>Google Sign-In Client ID:</strong> ${cfg.hasGoogleClientId ? "Configured ✓" : "Missing — add <code>GOOGLE_CLIENT_ID</code> to <code>.env</code>"}</div>
            </div>
            <div class="check-item">
              <span class="check-badge ok">✓</span>
              <div><strong>SQLite Database:</strong> Active (${counts.users || 0} users · ${counts.playlists || 0} playlists · ${counts.tracks || 0} tracks)</div>
            </div>
            <div class="check-item">
              <span class="check-badge ${cfg.lastSync ? "ok" : ""}">${cfg.lastSync ? "✓" : "…"}</span>
              <div><strong>Last Sync:</strong> ${cfg.lastSync ? escapeHtml(formatDate(cfg.lastSync)) : "Not synced yet (showing pre-seeded folders)"}</div>
            </div>
          </div>
        </div>

        <div class="setup-card">
          <h3>Your <code>.env</code> Configuration</h3>
          <p style="font-size:0.82rem;color:var(--text-muted);margin:0 0 10px;">Paste your keys into <code>.env</code> inside the project folder, then restart <code>python3 server.py</code>.</p>
          <div class="code-box" id="envCodeBox">${escapeHtml(envSnippet)}</div>
          <div style="margin-top:10px;display:flex;gap:8px;">
            <button class="pill-btn gold-btn" id="copyEnvBtn">Copy .env Template</button>
            <a class="pill-btn" href="${escapeHtml(cfg.driveFolderUrl || "#")}" target="_blank" rel="noopener">↗ Open Drive</a>
          </div>
        </div>
      </div>

      <div class="setup-grid">
        <div class="setup-card">
          <h3>Step 1: Get <code>GOOGLE_DRIVE_API_KEY</code> (2 min)</h3>
          <ol class="step-list">
            <li>Open <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">Google Drive API</a> while signed into <strong>aaquibdata@gmail.com</strong> and click <strong>Enable</strong>.</li>
            <li>Go to <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Credentials</a> → <strong>Create Credentials → API key</strong>.</li>
            <li>Copy the key and restrict it to <strong>Google Drive API</strong> only.</li>
            <li>Paste it into <code>GOOGLE_DRIVE_API_KEY=</code> in <code>.env</code>, restart the server, and click <strong>Sync All Files Now</strong>.</li>
          </ol>
        </div>

        <div class="setup-card">
          <h3>Step 2: Get <code>GOOGLE_CLIENT_ID</code> for Playlists (2 min)</h3>
          <ol class="step-list">
            <li>In Google Cloud Console, open <strong>OAuth consent screen</strong> → choose <strong>External</strong> → fill App name &amp; email (<code>aaquibdata@gmail.com</code>).</li>
            <li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Credentials</a> → <strong>Create Credentials → OAuth client ID</strong> → <strong>Web application</strong>.</li>
            <li>Under <strong>Authorized JavaScript origins</strong>, add:<br><code>${escapeHtml(origin)}</code></li>
            <li>Paste the Client ID into <code>GOOGLE_CLIENT_ID=</code> in <code>.env</code> and restart.</li>
          </ol>
        </div>
      </div>

      ${
        archives.length
          ? `<div class="setup-card">
              <h3>Archive Downloads (.zip)</h3>
              ${archives
                .map(
                  (a) => `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
                    <span>${escapeHtml(a.name)} <span style="color:var(--text-dim);font-size:0.8rem;">(${formatBytes(a.sizeBytes)})</span></span>
                    <a class="pill-btn" href="${escapeHtml(a.webViewLink)}" target="_blank" rel="noopener">↗ Open</a>
                  </div>`
                )
                .join("")}
            </div>`
          : ""
      }
    `;
    bindBannerActions();
    $("copyEnvBtn").onclick = async () => {
      try {
        await navigator.clipboard.writeText(envSnippet);
        toast("Copied .env template to clipboard!", "ok");
      } catch (_) {
        toast("Select and copy the snippet manually.", "info");
      }
    };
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
    $("syncBtn").onclick = triggerDriveSync;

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

  // ------------------------------------------------------------------ Boot
  async function boot() {
    bindGlobalEvents();
    updateQueueUI();
    try {
      await Promise.all([loadConfig(), loadMe(), loadLibrary()]);
      renderView();
    } catch (err) {
      viewRoot.innerHTML = `<div class="empty-state"><h3>Unable to load app</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  boot();
})();
