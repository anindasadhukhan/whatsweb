import { ref, push, set, get, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db } from "./firebase-config.js";
import { compressChatPhoto, readMediaFile } from "./media.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PHOTO_TEXT_DURATION_MS = 5000;

const TEXT_BACKGROUNDS = [
  "linear-gradient(135deg, #FF8C1A 0%, #FF4500 100%)",
  "linear-gradient(135deg, #1E293B 0%, #0F172A 100%)",
  "linear-gradient(135deg, #0D9488 0%, #0369A1 100%)",
  "linear-gradient(135deg, #7C3AED 0%, #C026D3 100%)",
  "linear-gradient(135deg, #F43F5E 0%, #FB923C 100%)"
];

function defaultAvatar(uid) {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(uid)}&background=FF7A00&color=fff`;
}

function timeAgo(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

// Inject Creator & Viewer Modals once so index.html stays clean
function ensureModalsExist() {
  if (document.getElementById("moment-creator-modal")) return;

  const wrapper = document.createElement("div");
  wrapper.innerHTML = `
    <!-- Create Moment Modal -->
    <div id="moment-creator-modal" class="modal hidden">
      <div class="moment-creator-card">
        <div class="moment-creator-head">
          <h3>Share a Moment</h3>
          <button type="button" id="mc-close" class="moment-close-btn">✕</button>
        </div>

        <div class="moment-type-tabs">
          <button type="button" class="moment-type-tab active" data-type="text">Text</button>
          <button type="button" class="moment-type-tab" data-type="image">Photo</button>
          <button type="button" class="moment-type-tab" data-type="video">Video</button>
        </div>

        <!-- Text Mode -->
        <div id="mc-text-panel">
          <div id="mc-text-stage" class="moment-text-stage">
            <textarea id="mc-text-input" maxlength="300" placeholder="Type your Moment..."></textarea>
          </div>
          <div id="mc-swatches" class="moment-swatches" style="margin-top: 10px;"></div>
        </div>

        <!-- Photo / Video Mode -->
        <div id="mc-media-panel" class="moment-media-picker hidden">
          <label for="mc-file-input" id="mc-dropzone" class="moment-dropzone">
            <span id="mc-dropzone-label">Tap to choose a photo</span>
            <small id="mc-dropzone-hint">Auto-compressed for fast loading</small>
          </label>
          <input type="file" id="mc-file-input" style="display:none" />
          <img id="mc-img-preview" class="moment-preview-media hidden" alt="Preview" />
          <video id="mc-vid-preview" class="moment-preview-media hidden" controls playsinline></video>
          <input type="text" id="mc-caption-input" class="moment-caption-input" maxlength="160" placeholder="Add a caption (optional)..." />
        </div>

        <p id="mc-error" class="error-msg" style="margin-top: 0;"></p>
        <button type="button" id="mc-submit" class="btn-primary">Share Moment (24h)</button>
      </div>
    </div>

    <!-- Full-Screen Moment Viewer -->
    <div id="moment-viewer" class="moment-viewer hidden">
      <div id="mv-progress-row" class="mv-progress-row"></div>
      <div class="mv-header">
        <div class="mv-user">
          <img id="mv-avatar" src="" alt="" />
          <div>
            <h4 id="mv-username"></h4>
            <span id="mv-time" class="mv-time"></span>
          </div>
        </div>
        <div class="mv-actions">
          <button type="button" id="mv-delete" class="mv-icon-btn danger hidden" title="Delete Moment">🗑</button>
          <button type="button" id="mv-close" class="mv-icon-btn" title="Close">✕</button>
        </div>
      </div>

      <div id="mv-stage" class="mv-stage">
        <div id="mv-prev" class="mv-nav-zone prev"></div>
        <div id="mv-content" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;"></div>
        <div id="mv-caption" class="mv-caption hidden"></div>
        <div id="mv-next" class="mv-nav-zone next"></div>
      </div>

      <div id="mv-footer" class="mv-footer hidden">
        <button type="button" id="mv-views-btn" class="mv-views-btn">👁 0 views</button>
      </div>

      <div id="mv-viewers-sheet" class="mv-viewers-sheet hidden">
        <div class="mv-viewers-card">
          <div class="moment-creator-head">
            <h3 id="mv-viewers-title">Viewed by</h3>
            <button type="button" id="mv-viewers-close" class="moment-close-btn">✕</button>
          </div>
          <div id="mv-viewers-list" class="mv-viewers-list"></div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(wrapper);
}

export function initMoments(currentUser) {
  ensureModalsExist();

  const barEl = document.getElementById("moments-bar");
  if (!barEl) return () => {};

  // Data state
  const momentsByUser = new Map(); // uid -> Moment[]
  const userProfiles = new Map();  // uid -> { userId, photo }
  const momentListeners = new Map(); // uid -> unsubscribe()
  userProfiles.set(currentUser.userId, currentUser);

  // Viewer state
  let viewerOwnerId = null;
  let viewerIndex = 0;
  let rafId = null;
  let activeVideoEl = null;
  let paused = false;
  let pauseElapsed = 0;

  // Creator state
  let creatorType = "text";
  let selectedBg = TEXT_BACKGROUNDS[0];
  let selectedFile = null;
  let previewObjectUrl = null;

  // DOM refs (Creator)
  const creatorModal = document.getElementById("moment-creator-modal");
  const mcTextPanel = document.getElementById("mc-text-panel");
  const mcTextStage = document.getElementById("mc-text-stage");
  const mcTextInput = document.getElementById("mc-text-input");
  const mcSwatches = document.getElementById("mc-swatches");
  const mcMediaPanel = document.getElementById("mc-media-panel");
  const mcDropzoneLabel = document.getElementById("mc-dropzone-label");
  const mcDropzoneHint = document.getElementById("mc-dropzone-hint");
  const mcFileInput = document.getElementById("mc-file-input");
  const mcImgPreview = document.getElementById("mc-img-preview");
  const mcVidPreview = document.getElementById("mc-vid-preview");
  const mcCaptionInput = document.getElementById("mc-caption-input");
  const mcError = document.getElementById("mc-error");
  const mcSubmit = document.getElementById("mc-submit");

  // DOM refs (Viewer)
  const viewerEl = document.getElementById("moment-viewer");
  const mvProgressRow = document.getElementById("mv-progress-row");
  const mvAvatar = document.getElementById("mv-avatar");
  const mvUsername = document.getElementById("mv-username");
  const mvTime = document.getElementById("mv-time");
  const mvDelete = document.getElementById("mv-delete");
  const mvContent = document.getElementById("mv-content");
  const mvCaption = document.getElementById("mv-caption");
  const mvFooter = document.getElementById("mv-footer");
  const mvViewsBtn = document.getElementById("mv-views-btn");
  const mvViewersSheet = document.getElementById("mv-viewers-sheet");
  const mvViewersList = document.getElementById("mv-viewers-list");
  const mvViewersTitle = document.getElementById("mv-viewers-title");

  // Render gradient swatches
  mcSwatches.innerHTML = "";
  TEXT_BACKGROUNDS.forEach((bg, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "moment-swatch" + (idx === 0 ? " active" : "");
    btn.style.background = bg;
    btn.onclick = () => {
      selectedBg = bg;
      mcTextStage.style.background = bg;
      mcSwatches.querySelectorAll(".moment-swatch").forEach((s) => s.classList.remove("active"));
      btn.classList.add("active");
    };
    mcSwatches.appendChild(btn);
  });
  mcTextStage.style.background = selectedBg;

  async function ensureProfile(uid) {
    if (userProfiles.has(uid)) return userProfiles.get(uid);
    const snap = await get(ref(db, `users/${uid}`));
    const profile = snap.exists()
      ? snap.val()
      : { userId: uid, photo: defaultAvatar(uid) };
    userProfiles.set(uid, profile);
    return profile;
  }

  function subscribeUserMoments(uid) {
    if (momentListeners.has(uid)) return;
    const unsub = onValue(ref(db, `moments/${uid}`), async (snap) => {
      const raw = snap.val();
      const now = Date.now();
      const active = [];

      if (raw) {
        for (const [id, item] of Object.entries(raw)) {
          if (item.expiresAt && item.expiresAt > now) {
            active.push({ id, ...item });
          } else if (uid === currentUser.userId) {
            // Auto-clean own expired moments from Firebase
            remove(ref(db, `moments/${uid}/${id}`)).catch(() => {});
          }
        }
      }

      active.sort((a, b) => a.createdAt - b.createdAt);
      if (active.length > 0) {
        momentsByUser.set(uid, active);
        await ensureProfile(uid);
      } else {
        momentsByUser.delete(uid);
      }
      renderMomentsBar();
    });
    momentListeners.set(uid, unsub);
  }

  // Always listen to current user's own Moments
  subscribeUserMoments(currentUser.userId);

  // Listen to existing chat contacts only (Contacts-Only Privacy)
  const unsubContacts = onValue(ref(db, `user_chats/${currentUser.userId}`), (snap) => {
    const data = snap.val() || {};
    const partnerIds = new Set(Object.keys(data));
    partnerIds.add(currentUser.userId);

    for (const pid of partnerIds) {
      subscribeUserMoments(pid);
    }

    for (const [uid, unsub] of momentListeners.entries()) {
      if (!partnerIds.has(uid)) {
        unsub();
        momentListeners.delete(uid);
        momentsByUser.delete(uid);
      }
    }
    renderMomentsBar();
  });

  function hasUnseen(uid) {
    const list = momentsByUser.get(uid) || [];
    if (uid === currentUser.userId) return list.length > 0;
    return list.some((m) => !m.views || !m.views[currentUser.userId]);
  }

  function renderMomentsBar() {
    barEl.innerHTML = "";

    const head = document.createElement("div");
    head.className = "moments-bar-head";

    const title = document.createElement("span");
    title.className = "moments-bar-title";
    title.textContent = "Moments";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "moments-add-link";
    addBtn.textContent = "+ Add";
    addBtn.onclick = () => openCreator("text");

    head.append(title, addBtn);

    const strip = document.createElement("div");
    strip.className = "moments-strip";

    // 1. Current user's bubble
    const myMoments = momentsByUser.get(currentUser.userId) || [];
    const myBubble = document.createElement("div");
    myBubble.className = "moment-bubble";

    const myRing = document.createElement("div");
    myRing.className = "moment-ring " + (myMoments.length > 0 ? "unseen" : "empty");

    const myImg = document.createElement("img");
    myImg.src = currentUser.photo || defaultAvatar(currentUser.userId);
    myImg.alt = "My Moment";

    const plusBadge = document.createElement("span");
    plusBadge.className = "moment-plus-badge";
    plusBadge.textContent = "+";
    plusBadge.title = "Add Moment";
    plusBadge.onclick = (e) => {
      e.stopPropagation();
      openCreator("text");
    };

    myRing.append(myImg, plusBadge);

    const myLabel = document.createElement("span");
    myLabel.className = "moment-label";
    myLabel.textContent = myMoments.length > 0 ? "My Moment" : "Add";

    myBubble.append(myRing, myLabel);
    myBubble.onclick = () => {
      if (myMoments.length > 0) openViewer(currentUser.userId);
      else openCreator("text");
    };
    strip.appendChild(myBubble);

    // 2. Chat contacts' active Moments (unseen first, then newest)
    const contactUids = Array.from(momentsByUser.keys()).filter((id) => id !== currentUser.userId);
    contactUids.sort((a, b) => {
      const aUnseen = hasUnseen(a) ? 1 : 0;
      const bUnseen = hasUnseen(b) ? 1 : 0;
      if (aUnseen !== bUnseen) return bUnseen - aUnseen;
      const aLatest = momentsByUser.get(a).at(-1)?.createdAt || 0;
      const bLatest = momentsByUser.get(b).at(-1)?.createdAt || 0;
      return bLatest - aLatest;
    });

    for (const uid of contactUids) {
      const profile = userProfiles.get(uid) || { userId: uid, photo: defaultAvatar(uid) };
      const bubble = document.createElement("div");
      bubble.className = "moment-bubble";

      const ring = document.createElement("div");
      ring.className = "moment-ring " + (hasUnseen(uid) ? "unseen" : "");

      const img = document.createElement("img");
      img.src = profile.photo || defaultAvatar(uid);
      img.alt = profile.userId;
      ring.appendChild(img);

      const label = document.createElement("span");
      label.className = "moment-label";
      label.textContent = profile.userId;

      bubble.append(ring, label);
      bubble.onclick = () => openViewer(uid);
      strip.appendChild(bubble);
    }

    barEl.append(head, strip);
  }

  /* ---------------- CREATOR MODAL ---------------- */

  function resetPreview() {
    selectedFile = null;
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    mcFileInput.value = "";
    mcImgPreview.classList.add("hidden");
    mcVidPreview.classList.add("hidden");
    mcVidPreview.pause();
    mcVidPreview.removeAttribute("src");
  }

  function setCreatorType(type) {
    creatorType = type;
    mcError.textContent = "";
    resetPreview();

    creatorModal.querySelectorAll(".moment-type-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.type === type);
    });

    if (type === "text") {
      mcTextPanel.classList.remove("hidden");
      mcMediaPanel.classList.add("hidden");
    } else {
      mcTextPanel.classList.add("hidden");
      mcMediaPanel.classList.remove("hidden");
      mcFileInput.accept = type === "image" ? "image/*" : "video/*";
      mcDropzoneLabel.textContent = type === "image" ? "Tap to choose a photo" : "Tap to choose a short video";
      mcDropzoneHint.textContent = type === "image" ? "Auto-compressed for fast loading" : "Maximum size: 2 MB";
    }
  }

  function openCreator(type = "text") {
    mcTextInput.value = "";
    mcCaptionInput.value = "";
    setCreatorType(type);
    creatorModal.classList.remove("hidden");
  }

  function closeCreator() {
    resetPreview();
    creatorModal.classList.add("hidden");
  }

  document.getElementById("mc-close").onclick = closeCreator;
  creatorModal.querySelectorAll(".moment-type-tab").forEach((btn) => {
    btn.onclick = () => setCreatorType(btn.dataset.type);
  });

  mcFileInput.onchange = (e) => {
    mcError.textContent = "";
    const file = e.target.files?.[0];
    if (!file) return;

    if (creatorType === "video" && file.size > 2 * 1024 * 1024) {
      mcError.textContent = "Video is too large. Maximum allowed size is 2 MB.";
      resetPreview();
      return;
    }

    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    selectedFile = file;
    previewObjectUrl = URL.createObjectURL(file);

    if (creatorType === "image") {
      mcImgPreview.src = previewObjectUrl;
      mcImgPreview.classList.remove("hidden");
      mcVidPreview.classList.add("hidden");
    } else {
      mcVidPreview.src = previewObjectUrl;
      mcVidPreview.classList.remove("hidden");
      mcImgPreview.classList.add("hidden");
    }
  };

  mcSubmit.onclick = async () => {
    mcError.textContent = "";
    const now = Date.now();
    const payload = {
      userId: currentUser.userId,
      type: creatorType,
      createdAt: now,
      expiresAt: now + DAY_MS
    };

    try {
      mcSubmit.disabled = true;
      mcSubmit.textContent = "Sharing...";

      if (creatorType === "text") {
        const text = mcTextInput.value.trim();
        if (!text) throw new Error("Please type something for your Moment.");
        payload.text = text;
        payload.bg = selectedBg;
      } else if (creatorType === "image") {
        if (!selectedFile) throw new Error("Please select a photo first.");
        payload.fileData = await compressChatPhoto(selectedFile);
        const cap = mcCaptionInput.value.trim();
        if (cap) payload.caption = cap;
      } else if (creatorType === "video") {
        if (!selectedFile) throw new Error("Please select a video first.");
        payload.fileData = await readMediaFile(selectedFile);
        const cap = mcCaptionInput.value.trim();
        if (cap) payload.caption = cap;
      }

      await push(ref(db, `moments/${currentUser.userId}`), payload);
      closeCreator();
    } catch (err) {
      mcError.textContent = err.message || "Could not share Moment.";
    } finally {
      mcSubmit.disabled = false;
      mcSubmit.textContent = "Share Moment (24h)";
    }
  };

  /* ---------------- FULL-SCREEN VIEWER ---------------- */

  function stopPlaybackTimer() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (activeVideoEl) {
      activeVideoEl.pause();
      activeVideoEl.onended = null;
      activeVideoEl = null;
    }
  }

  function closeViewer() {
    stopPlaybackTimer();
    mvViewersSheet.classList.add("hidden");
    viewerEl.classList.add("hidden");
    viewerOwnerId = null;
  }

  function openViewer(ownerId) {
    const list = momentsByUser.get(ownerId);
    if (!list || list.length === 0) return;

    viewerOwnerId = ownerId;
    // Start at first unseen moment for contacts, or index 0 for own
    const firstUnseen = ownerId === currentUser.userId
      ? 0
      : list.findIndex((m) => !m.views || !m.views[currentUser.userId]);
    viewerIndex = firstUnseen >= 0 ? firstUnseen : 0;

    viewerEl.classList.remove("hidden");
    renderViewerSlide();
  }

  function goToSlide(delta) {
    const list = momentsByUser.get(viewerOwnerId) || [];
    const nextIdx = viewerIndex + delta;
    if (nextIdx < 0) {
      viewerIndex = 0;
      renderViewerSlide();
    } else if (nextIdx >= list.length) {
      closeViewer();
    } else {
      viewerIndex = nextIdx;
      renderViewerSlide();
    }
  }

  function renderViewerSlide() {
    stopPlaybackTimer();
    paused = false;
    pauseElapsed = 0;
    mvViewersSheet.classList.add("hidden");

    const list = momentsByUser.get(viewerOwnerId) || [];
    if (!list.length || !list[viewerIndex]) {
      closeViewer();
      return;
    }

    const moment = list[viewerIndex];
    const profile = userProfiles.get(viewerOwnerId) || { userId: viewerOwnerId, photo: defaultAvatar(viewerOwnerId) };
    const isOwn = viewerOwnerId === currentUser.userId;

    // Header
    mvAvatar.src = profile.photo || defaultAvatar(viewerOwnerId);
    mvUsername.textContent = isOwn ? "My Moment" : profile.userId;
    mvTime.textContent = timeAgo(moment.createdAt);
    mvDelete.classList.toggle("hidden", !isOwn);

    // Progress bars
    mvProgressRow.innerHTML = "";
    list.forEach((_, idx) => {
      const track = document.createElement("div");
      track.className = "mv-progress-track";
      const fill = document.createElement("div");
      fill.className = "mv-progress-fill";
      fill.style.width = idx < viewerIndex ? "100%" : "0%";
      track.appendChild(fill);
      mvProgressRow.appendChild(track);
    });
    const activeFill = mvProgressRow.children[viewerIndex].firstChild;

    // Content
    mvContent.innerHTML = "";
    if (moment.type === "text") {
      const card = document.createElement("div");
      card.className = "mv-text-card";
      card.style.background = moment.bg || TEXT_BACKGROUNDS[0];
      card.textContent = moment.text || "";
      mvContent.appendChild(card);
    } else if (moment.type === "image") {
      const img = document.createElement("img");
      img.className = "mv-media";
      img.src = moment.fileData;
      mvContent.appendChild(img);
    } else if (moment.type === "video") {
      const video = document.createElement("video");
      video.className = "mv-media";
      video.src = moment.fileData;
      video.playsInline = true;
      video.autoplay = true;
      video.controls = true;
      activeVideoEl = video;
      mvContent.appendChild(video);

      video.play().catch(() => {
        video.muted = true;
        video.play().catch(() => {});
      });

      video.onended = () => goToSlide(1);
    }

    // Caption
    if (moment.caption) {
      mvCaption.textContent = moment.caption;
      mvCaption.classList.remove("hidden");
    } else {
      mvCaption.classList.add("hidden");
    }

    // Mark as viewed if someone else's Moment
    if (!isOwn && (!moment.views || !moment.views[currentUser.userId])) {
      set(ref(db, `moments/${viewerOwnerId}/${moment.id}/views/${currentUser.userId}`), Date.now()).catch(() => {});
    }

    // Viewers button (only for own Moments)
    if (isOwn) {
      const count = moment.views ? Object.keys(moment.views).length : 0;
      mvViewsBtn.textContent = `👁 ${count} ${count === 1 ? "view" : "views"}`;
      mvFooter.classList.remove("hidden");
    } else {
      mvFooter.classList.add("hidden");
    }

    // Animate progress
    let startTime = performance.now();
    function tick(now) {
      if (paused) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (moment.type === "video" && activeVideoEl) {
        if (activeVideoEl.duration && !isNaN(activeVideoEl.duration)) {
          const pct = Math.min(100, (activeVideoEl.currentTime / activeVideoEl.duration) * 100);
          activeFill.style.width = `${pct}%`;
        }
        rafId = requestAnimationFrame(tick);
      } else {
        const elapsed = pauseElapsed + (now - startTime);
        const pct = Math.min(100, (elapsed / PHOTO_TEXT_DURATION_MS) * 100);
        activeFill.style.width = `${pct}%`;
        if (elapsed >= PHOTO_TEXT_DURATION_MS) {
          goToSlide(1);
        } else {
          rafId = requestAnimationFrame(tick);
        }
      }
    }
    rafId = requestAnimationFrame(tick);

    // Store resume helper on viewer for Viewers Sheet pause/resume
    viewerEl._pause = () => {
      if (paused) return;
      paused = true;
      pauseElapsed += performance.now() - startTime;
      if (activeVideoEl) activeVideoEl.pause();
    };
    viewerEl._resume = () => {
      if (!paused) return;
      paused = false;
      startTime = performance.now();
      if (activeVideoEl) activeVideoEl.play().catch(() => {});
    };
  }

  // Viewer controls
  document.getElementById("mv-close").onclick = closeViewer;
  document.getElementById("mv-prev").onclick = () => goToSlide(-1);
  document.getElementById("mv-next").onclick = () => goToSlide(1);

  mvDelete.onclick = async () => {
    const list = momentsByUser.get(currentUser.userId) || [];
    const target = list[viewerIndex];
    if (!target) return;
    if (!confirm("Delete this Moment?")) return;

    await remove(ref(db, `moments/${currentUser.userId}/${target.id}`));
    if (list.length <= 1) {
      closeViewer();
    } else {
      viewerIndex = Math.min(viewerIndex, list.length - 2);
      renderViewerSlide();
    }
  };

  mvViewsBtn.onclick = async () => {
    const list = momentsByUser.get(currentUser.userId) || [];
    const moment = list[viewerIndex];
    if (!moment) return;

    if (viewerEl._pause) viewerEl._pause();
    mvViewersList.innerHTML = "";

    const entries = Object.entries(moment.views || {}).sort((a, b) => b[1] - a[1]);
    mvViewersTitle.textContent = `Viewed by (${entries.length})`;

    if (entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-hint";
      empty.textContent = "No views yet.";
      mvViewersList.appendChild(empty);
    } else {
      for (const [uid, viewedAt] of entries) {
        const profile = await ensureProfile(uid);
        const row = document.createElement("div");
        row.className = "mv-viewer-row";

        const left = document.createElement("div");
        left.className = "mv-viewer-left";
        const img = document.createElement("img");
        img.src = profile.photo || defaultAvatar(uid);
        const name = document.createElement("span");
        name.textContent = profile.userId;
        left.append(img, name);

        const time = document.createElement("span");
        time.className = "mv-viewer-time";
        time.textContent = timeAgo(viewedAt);

        row.append(left, time);
        mvViewersList.appendChild(row);
      }
    }

    mvViewersSheet.classList.remove("hidden");
  };

  document.getElementById("mv-viewers-close").onclick = () => {
    mvViewersSheet.classList.add("hidden");
    if (viewerEl._resume) viewerEl._resume();
  };

  // Return cleanup function for logout
  return () => {
    closeViewer();
    unsubContacts();
    for (const unsub of momentListeners.values()) unsub();
    momentListeners.clear();
  };
}
