(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const state = {
    standalone: true,
    hasFfmpeg: false,
    sourceType: "", // upload | library | url
    sourceId: "",
    sourceExt: "",
    sourceUrl: "",
    trackId: "",
    title: "Baytul-Eman",
    isVideo: false,
    duration: 0,
    startSec: 0,
    endSec: 30,
    loopingSelection: false,
    activeMedia: null,
    lastClip: null,
    libraryTracks: [],
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
    return `${mins}:${String(rem).padStart(2, "0")}`;
  }

  function parseTime(str) {
    const clean = String(str || "").trim();
    if (!clean) return NaN;
    if (/^\d+(\.\d+)?$/.test(clean)) return parseFloat(clean);
    const parts = clean.split(":").map((p) => parseFloat(p));
    if (parts.some((n) => !Number.isFinite(n))) return NaN;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return NaN;
  }

  function fmtBytes(bytes) {
    if (!bytes) return "—";
    const units = ["B", "KB", "MB", "GB"];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function toast(msg, type = "info") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    $("toastStack").appendChild(el);
    setTimeout(() => el.remove(), 3500);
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
    } catch (_) {}
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ------------------------------------------------------------------ Timeline & Trim
  function syncTimelineUI() {
    const dur = Math.max(1, state.duration || Math.max(state.endSec, 60));
    state.startSec = Math.max(0, Math.min(state.startSec, dur - 1));
    state.endSec = Math.max(state.startSec + 1, Math.min(state.endSec, dur));
    if (state.endSec - state.startSec > 120) {
      state.endSec = Math.min(dur, state.startSec + 120);
    }

    const ss = $("startSlider");
    const es = $("endSlider");
    ss.max = dur;
    es.max = dur;
    ss.value = state.startSec;
    es.value = state.endSec;

    $("startInput").value = fmtTime(state.startSec);
    $("endInput").value = fmtTime(state.endSec);
    $("tickStart").textContent = fmtTime(state.startSec);
    $("tickTotal").textContent = fmtTime(dur);

    const selLen = state.endSec - state.startSec;
    $("selectedDurBadge").textContent = `${selLen.toFixed(1)}s selected`;

    const leftPct = (state.startSec / dur) * 100;
    const widthPct = ((state.endSec - state.startSec) / dur) * 100;
    $("timelineRange").style.left = `${leftPct}%`;
    $("timelineRange").style.width = `${widthPct}%`;
  }

  function loadPreview(previewUrl, labelName, isVideo, initialStart = 0, knownDuration = 0) {
    state.isVideo = !!isVideo;
    state.loopingSelection = false;
    $("previewLoopBtn").textContent = "▶ Preview Selection";

    const vid = $("videoPreview");
    const aud = $("audioPreview");
    vid.pause();
    aud.pause();

    if (isVideo) {
      aud.hidden = true;
      vid.hidden = false;
      vid.src = previewUrl;
      state.activeMedia = vid;
      $("modeSelect").value = "status_video";
    } else {
      vid.hidden = true;
      aud.hidden = false;
      aud.src = previewUrl;
      state.activeMedia = aud;
      $("modeSelect").value = "status_video";
    }

    // Hide video_clip option if source is audio-only
    const vcOpt = $("modeSelect").querySelector("option[value='video_clip']");
    if (vcOpt) vcOpt.disabled = !isVideo;

    $("loadedName").textContent = labelName;
    $("trimmerPanel").hidden = false;
    $("exportPanel").hidden = false;

    const cleanTitle = (labelName || "Baytul-Eman").replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
    if (cleanTitle) $("titleInput").value = cleanTitle.slice(0, 90);

    const applyDuration = (d) => {
      state.duration = Math.max(1, d || knownDuration || 120);
      state.startSec = Math.max(0, Math.min(initialStart || 0, Math.max(0, state.duration - 1)));
      state.endSec = Math.min(state.duration, state.startSec + 30);
      syncTimelineUI();
      if (initialStart > 0 && state.activeMedia) {
        try {
          state.activeMedia.currentTime = state.startSec;
        } catch (_) {}
      }
    };

    if (knownDuration > 0) applyDuration(knownDuration);
    state.activeMedia.onloadedmetadata = () => {
      if (Number.isFinite(state.activeMedia.duration) && state.activeMedia.duration > 0) {
        applyDuration(state.activeMedia.duration);
      }
    };
    state.activeMedia.ontimeupdate = () => {
      if (state.loopingSelection && state.activeMedia.currentTime >= state.endSec) {
        state.activeMedia.currentTime = state.startSec;
        state.activeMedia.play().catch(() => {});
      }
    };
    if (!knownDuration) applyDuration(120);
  }

  // ------------------------------------------------------------------ Source Loaders
  function uploadSourceFile(file) {
    if (!file) return;
    if (file.size > 200 * 1024 * 1024) {
      toast("File exceeds 200 MB limit.", "err");
      return;
    }
    const wrap = $("uploadProgWrap");
    const fill = $("uploadProgFill");
    const pct = $("uploadProgPct");
    wrap.hidden = false;
    fill.style.width = "0%";
    pct.textContent = "0%";
    $("dzTitle").textContent = `Uploading ${file.name}…`;

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/status-studio/upload", true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-Source-Filename", encodeURIComponent(file.name));

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const p = Math.round((e.loaded / e.total) * 100);
        fill.style.width = `${p}%`;
        pct.textContent = `${p}%`;
      }
    };
    xhr.onload = () => {
      wrap.hidden = true;
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) {
        state.sourceType = "upload";
        state.sourceId = data.sourceId;
        state.sourceExt = data.ext;
        state.sourceUrl = "";
        state.trackId = "";
        $("dzTitle").textContent = `Loaded: ${data.filename} (${fmtBytes(data.sizeBytes)})`;
        loadPreview(data.previewUrl, data.filename, data.isVideo, 0, data.duration);
        toast("Source loaded! Adjust Start & End to cut.", "ok");
      } else {
        $("dzTitle").textContent = "Drop any MP3, Audio, or Video file here";
        toast(data.error || "Upload failed.", "err");
      }
    };
    xhr.onerror = () => {
      wrap.hidden = true;
      toast("Network error uploading source.", "err");
    };
    xhr.send(file);
  }

  function loadLibraryTrack(trackId, startAt = 0) {
    const tr = state.libraryTracks.find((t) => t.id === trackId);
    if (!tr) return;
    state.sourceType = "library";
    state.trackId = tr.id;
    state.sourceId = "";
    state.sourceExt = "";
    state.sourceUrl = "";
    loadPreview(tr.streamUrl, tr.title, false, startAt, 0);
    toast(`Loaded "${tr.title}"`, "ok");
  }

  // ------------------------------------------------------------------ Cut & Share
  async function updateWhatsAppHref() {
    if (!state.lastClip) return;
    const mobile = $("mobileInput").value.trim();
    const caption = $("captionInput").value.trim();
    try {
      const res = await api("/api/status-studio/whatsapp", {
        method: "POST",
        body: JSON.stringify({
          mobile,
          caption,
          title: state.lastClip.title,
          clipUrl: state.lastClip.shareUrl,
        }),
      });
      $("waShareBtn").href = res.whatsappUrl;
      $("waShareBtn").textContent = res.mobileDigits
        ? `Send via WhatsApp (+${res.mobileDigits})`
        : "Share on WhatsApp";
    } catch (_) {}
  }

  function showClipResult(clip) {
    state.lastClip = clip;
    $("resultPanel").hidden = false;
    $("resultMeta").textContent = `${clip.title} · ${fmtTime(clip.startSec)} – ${fmtTime(clip.endSec)} (${clip.duration.toFixed(1)}s) · ${clip.ext.toUpperCase()} · ${fmtBytes(clip.sizeBytes)}`;
    const mediaBox = $("resultMedia");
    if (clip.ext === "mp4") {
      mediaBox.innerHTML = `<video controls playsinline src="${esc(clip.url)}"></video>`;
    } else {
      mediaBox.innerHTML = `<audio controls src="${esc(clip.url)}"></audio>`;
    }
    $("saveClipBtn").href = `${clip.url}?download=1`;
    $("saveClipBtn").setAttribute("download", clip.filename);
    $("waShareBtn").href = clip.whatsappUrl || `https://wa.me/?text=${encodeURIComponent(clip.shareUrl)}`;
    updateWhatsAppHref();

    // Show native file share button when supported (Android / iOS WhatsApp Status!)
    const nativeBtn = $("nativeShareBtn");
    if (navigator.canShare && navigator.share) {
      nativeBtn.hidden = false;
    } else {
      nativeBtn.hidden = true;
    }

    $("resultPanel").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function renderCutClip() {
    const btn = $("cutBtn");
    const statusTxt = $("cutStatusText");
    btn.disabled = true;
    statusTxt.textContent = "Cutting & rendering status clip… (may take 5–20s)";
    try {
      const payload = {
        sourceType: state.sourceType,
        sourceId: state.sourceId,
        sourceExt: state.sourceExt,
        sourceUrl: state.sourceUrl,
        trackId: state.trackId,
        isVideo: state.isVideo,
        startSec: state.startSec,
        endSec: state.endSec,
        mode: $("modeSelect").value,
        title: $("titleInput").value.trim() || "Baytul-Eman",
        subtitle: $("subtitleInput").value.trim(),
        fade: $("fadeCheck").checked,
        mobile: $("mobileInput").value.trim(),
        caption: $("captionInput").value.trim(),
      };
      const res = await api("/api/status-studio/cut", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      statusTxt.textContent = "";
      showClipResult(res.clip);
      loadClipsList();
      toast("Status clip created!", "ok");
    } catch (err) {
      statusTxt.textContent = "";
      toast(err.message || "Could not create clip.", "err");
    } finally {
      btn.disabled = false;
    }
  }

  async function loadClipsList() {
    try {
      const data = await api("/api/status-studio/status");
      state.standalone = !!data.standalone;
      state.hasFfmpeg = !!data.ffmpeg;
      const es = $("engineStatus");
      es.textContent = data.ffmpeg ? "ffmpeg ready ✓" : "ffmpeg missing!";
      es.className = `chip-info ${data.ffmpeg ? "ok" : "err"}`;
      $("backHomeBtn").hidden = !!data.standalone;

      const list = $("recentClipsList");
      const clips = data.clips || [];
      if (!clips.length) {
        list.innerHTML = `<div style="color:var(--dim);font-size:0.84rem;text-align:center;padding:18px 0;">No status clips yet. Cut your first clip above!</div>`;
        return;
      }
      list.innerHTML = clips
        .map(
          (c) => `
          <div class="clip-row">
            <div class="clip-meta">
              <div class="clip-title">${esc(c.title)}</div>
              <div class="clip-sub">${fmtTime(c.startSec)} – ${fmtTime(c.endSec)} (${c.duration.toFixed(1)}s) · ${esc(c.ext.toUpperCase())} · ${fmtBytes(c.sizeBytes)}</div>
            </div>
            <div class="clip-btns">
              <button class="pill-btn" data-open-clip="${esc(c.id)}">Preview / Share</button>
              <button class="pill-btn" style="color:var(--danger);" data-del-clip="${esc(c.id)}">Delete</button>
            </div>
          </div>
        `
        )
        .join("");

      list.querySelectorAll("[data-open-clip]").forEach((b) => {
        b.onclick = () => {
          const found = clips.find((x) => x.id === b.dataset.openClip);
          if (found) showClipResult(found);
        };
      });
      list.querySelectorAll("[data-del-clip]").forEach((b) => {
        b.onclick = async () => {
          try {
            await api(`/api/status-studio/clips/${b.dataset.delClip}`, { method: "DELETE" });
            toast("Clip deleted.");
            loadClipsList();
          } catch (err) {
            toast(err.message, "err");
          }
        };
      });
    } catch (err) {
      $("engineStatus").textContent = "Offline";
      $("engineStatus").className = "chip-info err";
    }
  }

  async function tryLoadEmbeddedLibrary() {
    try {
      const data = await api("/api/library?format=all&sort=name");
      const tracks = (data.tracks || []).filter((t) => t.isPlayable && t.streamUrl);
      if (!tracks.length) return;
      state.libraryTracks = tracks;
      $("tabLibraryBtn").hidden = false;
      $("librarySelect").innerHTML = tracks
        .map((t) => `<option value="${esc(t.id)}">${esc(t.title)} (${esc(t.collection)})</option>`)
        .join("");

      const qp = new URLSearchParams(window.location.search);
      const tid = qp.get("trackId");
      const startAt = parseFloat(qp.get("t") || "0") || 0;
      if (tid && tracks.some((t) => t.id === tid)) {
        switchSourceTab("library");
        $("librarySelect").value = tid;
        loadLibraryTrack(tid, startAt);
      }
    } catch (_) {
      // Standalone mode has no /api/library — totally fine!
    }
  }

  function switchSourceTab(name) {
    document.querySelectorAll(".src-tab").forEach((b) => b.classList.toggle("active", b.dataset.srcTab === name));
    $("srcPaneUpload").hidden = name !== "upload";
    $("srcPaneLibrary").hidden = name !== "library";
    $("srcPaneUrl").hidden = name !== "url";
  }

  // ------------------------------------------------------------------ Events
  function bindEvents() {
    document.querySelectorAll(".src-tab").forEach((btn) => {
      btn.onclick = () => switchSourceTab(btn.dataset.srcTab);
    });

    const dz = $("dropzone");
    const fi = $("fileInput");
    dz.onclick = () => fi.click();
    fi.onchange = () => uploadSourceFile(fi.files?.[0]);
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      uploadSourceFile(e.dataTransfer?.files?.[0]);
    });

    $("loadLibTrackBtn").onclick = () => loadLibraryTrack($("librarySelect").value, 0);
    $("loadUrlBtn").onclick = () => {
      const u = $("urlInput").value.trim();
      if (!u.startsWith("http://") && !u.startsWith("https://")) {
        toast("Please enter a valid http(s) audio or video URL.", "err");
        return;
      }
      state.sourceType = "url";
      state.sourceUrl = u;
      state.sourceId = "";
      state.trackId = "";
      const isVid = /\.(mp4|mov|webm|mkv|m4v)(\?|$)/i.test(u);
      loadPreview(u, u.split("/").pop().split("?")[0] || "Media URL", isVid, 0, 0);
      toast("URL loaded!");
    };

    // Sliders & manual time inputs
    $("startSlider").oninput = (e) => {
      state.startSec = parseFloat(e.target.value) || 0;
      if (state.endSec <= state.startSec + 1) state.endSec = Math.min(state.duration, state.startSec + 1);
      syncTimelineUI();
      if (state.activeMedia) state.activeMedia.currentTime = state.startSec;
    };
    $("endSlider").oninput = (e) => {
      state.endSec = parseFloat(e.target.value) || 30;
      if (state.endSec <= state.startSec + 1) state.startSec = Math.max(0, state.endSec - 1);
      syncTimelineUI();
    };
    $("startInput").onchange = (e) => {
      const v = parseTime(e.target.value);
      if (Number.isFinite(v)) state.startSec = v;
      syncTimelineUI();
    };
    $("endInput").onchange = (e) => {
      const v = parseTime(e.target.value);
      if (Number.isFinite(v)) state.endSec = v;
      syncTimelineUI();
    };

    $("setStartNowBtn").onclick = () => {
      if (!state.activeMedia) return;
      state.startSec = state.activeMedia.currentTime || 0;
      if (state.endSec <= state.startSec + 1) state.endSec = Math.min(state.duration, state.startSec + 30);
      syncTimelineUI();
    };
    $("setEndNowBtn").onclick = () => {
      if (!state.activeMedia) return;
      state.endSec = state.activeMedia.currentTime || state.startSec + 30;
      syncTimelineUI();
    };
    $("previewLoopBtn").onclick = () => {
      if (!state.activeMedia) return;
      state.loopingSelection = !state.loopingSelection;
      if (state.loopingSelection) {
        state.activeMedia.currentTime = state.startSec;
        state.activeMedia.play().catch(() => {});
        $("previewLoopBtn").textContent = "❚❚ Stop Selection";
      } else {
        state.activeMedia.pause();
        $("previewLoopBtn").textContent = "▶ Preview Selection";
      }
    };

    document.querySelectorAll(".chip[data-len]").forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll(".chip[data-len]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const len = parseFloat(btn.dataset.len);
        state.endSec = Math.min(state.duration || 120, state.startSec + len);
        syncTimelineUI();
      };
    });

    $("cutBtn").onclick = renderCutClip;
    $("mobileInput").oninput = updateWhatsAppHref;
    $("captionInput").oninput = updateWhatsAppHref;
    $("refreshClipsBtn").onclick = loadClipsList;

    $("copyLinkBtn").onclick = async () => {
      if (!state.lastClip) return;
      try {
        await navigator.clipboard.writeText(state.lastClip.shareUrl);
        toast("Shareable clip link copied!", "ok");
      } catch (_) {
        toast("Could not copy automatically.", "err");
      }
    };

    $("nativeShareBtn").onclick = async () => {
      if (!state.lastClip) return;
      try {
        const res = await fetch(state.lastClip.url);
        const blob = await res.blob();
        const file = new File([blob], state.lastClip.filename, { type: state.lastClip.mimeType });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: state.lastClip.title,
            text: $("captionInput").value.trim() || state.lastClip.title,
            files: [file],
          });
        } else {
          await navigator.share({
            title: state.lastClip.title,
            url: state.lastClip.shareUrl,
          });
        }
      } catch (_) {}
    };
  }

  // ------------------------------------------------------------------ Boot
  bindEvents();
  loadClipsList();
  tryLoadEmbeddedLibrary();
})();
