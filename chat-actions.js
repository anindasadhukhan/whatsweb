import { ref, get, set, update, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db } from "./firebase-config.js";

function getPreviewLabel(msg) {
  const type = msg.type || "text";
  if (type === "image") return "📷 Photo";
  if (type === "video") return "🎥 Video";
  if (type === "audio") return `🎤 Voice (${msg.duration || "0:00"})`;
  if (type === "document") return `📄 ${msg.fileName || "Document"}`;
  return msg.text || "";
}

// Inject Message Action Sheet & Edit Modal once
function ensureActionModals() {
  if (document.getElementById("msg-action-modal")) return;

  const wrap = document.createElement("div");
  wrap.innerHTML = `
    <!-- Message Action Sheet (Edit / Pin / Delete) -->
    <div id="msg-action-modal" class="modal hidden">
      <div id="msg-action-card" class="msg-action-card"></div>
    </div>

    <!-- Edit Message Modal -->
    <div id="edit-msg-modal" class="modal hidden">
      <div class="modal-content" style="max-width: 380px;">
        <h3>Edit Message</h3>
        <textarea id="edit-msg-input" rows="3" style="width:100%;padding:11px 13px;border:1.5px solid var(--border);border-radius:12px;font-size:14.5px;outline:none;resize:vertical;"></textarea>
        <div class="modal-actions">
          <button type="button" id="btn-cancel-edit" class="btn-secondary">Cancel</button>
          <button type="button" id="btn-save-edit" class="btn-primary">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
}

export function initChatActions({ getCurrentUser, getActivePartner, getMessagesBox, onRoomStateChange }) {
  ensureActionModals();

  // Room state
  let currentRoomId = null;
  let roomUnsubs = [];
  let currentPin = null;
  let clearedAt = 0;
  let isMuted = false;
  let iBlockedPartner = false;
  let partnerBlockedMe = false;

  // Search state
  let searchHits = [];
  let activeHitIndex = -1;

  // DOM Elements
  const menuBtn = document.getElementById("btn-chat-menu");
  const menuDropdown = document.getElementById("chat-menu-dropdown");
  const muteLabel = document.getElementById("menu-mute-label");
  const blockLabel = document.getElementById("menu-block-label");
  const partnerSubEl = document.getElementById("partner-mobile");

  const searchBar = document.getElementById("chat-search-bar");
  const searchInput = document.getElementById("chat-search-input");
  const searchCount = document.getElementById("search-count");

  const pinnedBanner = document.getElementById("pinned-banner");
  const pinnedTitle = document.getElementById("pinned-bar-title");
  const pinnedText = document.getElementById("pinned-bar-text");
  const unpinBannerBtn = document.getElementById("btn-unpin-banner");

  const blockedBanner = document.getElementById("blocked-banner");
  const messageForm = document.getElementById("message-form");
  const recordingBar = document.getElementById("recording-bar");

  const actionModal = document.getElementById("msg-action-modal");
  const actionCard = document.getElementById("msg-action-card");
  const editModal = document.getElementById("edit-msg-modal");
  const editInput = document.getElementById("edit-msg-input");
  const saveEditBtn = document.getElementById("btn-save-edit");

  let editingMsgId = null;

  function getRoomId(uid1, uid2) {
    return [uid1, uid2].sort().join("_");
  }

  /* ---------------- THREE-DOTS MENU ---------------- */

  menuBtn.onclick = (e) => {
    e.stopPropagation();
    menuDropdown.classList.toggle("hidden");
  };

  document.addEventListener("click", (e) => {
    if (!menuDropdown.contains(e.target) && e.target !== menuBtn) {
      menuDropdown.classList.add("hidden");
    }
  });

  function updatePartnerSubtitle() {
    const partner = getActivePartner();
    if (!partner || !partnerSubEl) return;
    const parts = [`@${partner.userId}`];
    if (partner.mobile) parts.push(partner.mobile);
    if (isMuted) parts.push("🔕 Muted");
    partnerSubEl.textContent = parts.join(" • ");
  }

  function updateBlockUI() {
    const partner = getActivePartner();
    if (!partner) return;

    blockLabel.textContent = iBlockedPartner ? "Unblock user" : "Block user";

    if (iBlockedPartner) {
      messageForm.classList.add("hidden");
      recordingBar.classList.add("hidden");
      blockedBanner.innerHTML = `You blocked this contact. <button type="button" id="inline-unblock-btn">Unblock</button>`;
      blockedBanner.classList.remove("hidden");
      document.getElementById("inline-unblock-btn").onclick = toggleBlockUser;
    } else if (partnerBlockedMe) {
      messageForm.classList.add("hidden");
      recordingBar.classList.add("hidden");
      blockedBanner.textContent = "You cannot send messages to this contact.";
      blockedBanner.classList.remove("hidden");
    } else {
      blockedBanner.classList.add("hidden");
      if (recordingBar.classList.contains("hidden")) {
        messageForm.classList.remove("hidden");
      }
    }
  }

  async function toggleMuteNotifications() {
    const me = getCurrentUser();
    const partner = getActivePartner();
    if (!me || !partner) return;
    await update(ref(db, `user_chats/${me.userId}/${partner.userId}`), {
      muted: !isMuted
    });
  }

  async function clearChatForMe() {
    const me = getCurrentUser();
    const partner = getActivePartner();
    if (!me || !partner) return;
    if (!confirm("Clear all messages in this chat for you?")) return;

    await update(ref(db, `user_chats/${me.userId}/${partner.userId}`), {
      clearedAt: Date.now(),
      lastMessage: ""
    });
  }

  async function toggleBlockUser() {
    const me = getCurrentUser();
    const partner = getActivePartner();
    if (!me || !partner) return;

    const blockRef = ref(db, `blocks/${me.userId}/${partner.userId}`);
    if (iBlockedPartner) {
      await remove(blockRef);
    } else {
      if (!confirm(`Block ${partner.name || partner.userId}? They won't be able to send you messages.`)) return;
      await set(blockRef, true);
    }
  }

  menuDropdown.querySelectorAll(".chat-menu-item").forEach((btn) => {
    btn.onclick = async () => {
      menuDropdown.classList.add("hidden");
      const action = btn.dataset.action;
      if (action === "search") openSearchBar();
      else if (action === "mute") await toggleMuteNotifications();
      else if (action === "clear") await clearChatForMe();
      else if (action === "block") await toggleBlockUser();
    };
  });

  /* ---------------- IN-CHAT SEARCH ---------------- */

  function clearSearchHighlights() {
    const box = getMessagesBox();
    if (!box) return;
    box.querySelectorAll(".msg-text-body").forEach((el) => {
      el.textContent = el.dataset.rawText || el.textContent;
    });
    searchHits = [];
    activeHitIndex = -1;
    searchCount.textContent = "";
  }

  function applySearchHighlights() {
    clearSearchHighlights();
    const query = searchInput.value.trim();
    if (!query || searchBar.classList.contains("hidden")) return;

    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(${escaped})`, "gi");
    const box = getMessagesBox();

    box.querySelectorAll(".msg-text-body").forEach((el) => {
      const raw = el.dataset.rawText || el.textContent;
      el.dataset.rawText = raw;
      if (regex.test(raw)) {
        el.innerHTML = raw
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(regex, `<mark class="search-hit">$1</mark>`);
      }
    });

    searchHits = Array.from(box.querySelectorAll("mark.search-hit"));
    if (searchHits.length > 0) {
      activeHitIndex = searchHits.length - 1;
      focusSearchHit();
    } else {
      searchCount.textContent = "0 found";
    }
  }

  function focusSearchHit() {
    if (!searchHits.length) return;
    searchHits.forEach((m) => m.classList.remove("active-hit"));
    const target = searchHits[activeHitIndex];
    target.classList.add("active-hit");
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    searchCount.textContent = `${activeHitIndex + 1}/${searchHits.length}`;
  }

  function openSearchBar() {
    searchBar.classList.remove("hidden");
    searchInput.value = "";
    searchInput.focus();
    clearSearchHighlights();
  }

  function closeSearchBar() {
    searchBar.classList.add("hidden");
    searchInput.value = "";
    clearSearchHighlights();
  }

  searchInput.addEventListener("input", applySearchHighlights);
  document.getElementById("btn-search-prev").onclick = () => {
    if (!searchHits.length) return;
    activeHitIndex = (activeHitIndex - 1 + searchHits.length) % searchHits.length;
    focusSearchHit();
  };
  document.getElementById("btn-search-next").onclick = () => {
    if (!searchHits.length) return;
    activeHitIndex = (activeHitIndex + 1) % searchHits.length;
    focusSearchHit();
  };
  document.getElementById("btn-search-close").onclick = closeSearchBar;

  /* ---------------- PINNED MESSAGE BANNER ---------------- */

  function renderPinnedBanner() {
    if (!currentPin || !currentPin.msgId) {
      pinnedBanner.classList.add("hidden");
      return;
    }
    const me = getCurrentUser();
    const partner = getActivePartner();
    const who = currentPin.sender === me?.userId
      ? "You"
      : (partner?.name || partner?.userId || currentPin.sender);
    pinnedTitle.textContent = `📌 Pinned • ${who}`;
    pinnedText.textContent = currentPin.preview || "Message";
    pinnedBanner.classList.remove("hidden");
  }

  pinnedBanner.onclick = (e) => {
    if (e.target === unpinBannerBtn || !currentPin?.msgId) return;
    const box = getMessagesBox();
    const targetBubble = box?.querySelector(`[data-msg-id="${currentPin.msgId}"]`);
    if (targetBubble) {
      targetBubble.scrollIntoView({ behavior: "smooth", block: "center" });
      targetBubble.classList.remove("pin-flash");
      void targetBubble.offsetWidth;
      targetBubble.classList.add("pin-flash");
    }
  };

  unpinBannerBtn.onclick = async (e) => {
    e.stopPropagation();
    if (!currentRoomId) return;
    await remove(ref(db, `chat_pins/${currentRoomId}`));
  };

  /* ---------------- MESSAGE ACTIONS (EDIT / PIN / DELETE) ---------------- */

  async function syncLastMessagePreview(roomId, meId, partnerId) {
    const snap = await get(ref(db, `chats/${roomId}`));
    let latest = null;
    if (snap.exists()) {
      const all = Object.values(snap.val()).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
      latest = all.at(-1) || null;
    }

    const preview = latest ? getPreviewLabel(latest) : "";
    const ts = latest ? latest.timestamp : Date.now();

    await Promise.all([
      update(ref(db, `user_chats/${meId}/${partnerId}`), { lastMessage: preview, timestamp: ts }),
      update(ref(db, `user_chats/${partnerId}/${meId}`), { lastMessage: preview, timestamp: ts })
    ]);
  }

  async function deleteMessageForBoth(msgId) {
    const me = getCurrentUser();
    const partner = getActivePartner();
    if (!me || !partner || !currentRoomId) return;
    if (!confirm("Delete this message for everyone?")) return;

    await remove(ref(db, `chats/${currentRoomId}/${msgId}`));
    if (currentPin?.msgId === msgId) {
      await remove(ref(db, `chat_pins/${currentRoomId}`));
    }
    await syncLastMessagePreview(currentRoomId, me.userId, partner.userId);
  }

  async function togglePinMessage(msgId, msg) {
    const me = getCurrentUser();
    if (!me || !currentRoomId) return;

    if (currentPin?.msgId === msgId) {
      await remove(ref(db, `chat_pins/${currentRoomId}`));
    } else {
      await set(ref(db, `chat_pins/${currentRoomId}`), {
        msgId,
        sender: msg.sender,
        preview: getPreviewLabel(msg),
        pinnedBy: me.userId,
        pinnedAt: Date.now()
      });
    }
  }

  function openEditModal(msgId, msg) {
    editingMsgId = msgId;
    editInput.value = msg.text || "";
    editModal.classList.remove("hidden");
    editInput.focus();
  }

  document.getElementById("btn-cancel-edit").onclick = () => {
    editingMsgId = null;
    editModal.classList.add("hidden");
  };

  saveEditBtn.onclick = async () => {
    const newText = editInput.value.trim();
    const me = getCurrentUser();
    const partner = getActivePartner();
    if (!newText || !editingMsgId || !currentRoomId || !me || !partner) return;

    const msgId = editingMsgId;
    editingMsgId = null;
    editModal.classList.add("hidden");

    await update(ref(db, `chats/${currentRoomId}/${msgId}`), {
      text: newText,
      edited: true,
      editedAt: Date.now()
    });

    if (currentPin?.msgId === msgId) {
      await update(ref(db, `chat_pins/${currentRoomId}`), { preview: newText });
    }

    await syncLastMessagePreview(currentRoomId, me.userId, partner.userId);
  };

  function openMessageActionMenu(msgId, msg) {
    const me = getCurrentUser();
    if (!me) return;
    const isMine = msg.sender === me.userId;
    const isText = (msg.type || "text") === "text";
    const isPinned = currentPin?.msgId === msgId;

    actionCard.innerHTML = "";

    if (isMine && isText) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "msg-action-btn";
      editBtn.textContent = "✏️ Edit message";
      editBtn.onclick = () => {
        actionModal.classList.add("hidden");
        openEditModal(msgId, msg);
      };
      actionCard.appendChild(editBtn);
    }

    const pinBtn = document.createElement("button");
    pinBtn.type = "button";
    pinBtn.className = "msg-action-btn";
    pinBtn.textContent = isPinned ? "📌 Unpin message" : "📌 Pin message";
    pinBtn.onclick = async () => {
      actionModal.classList.add("hidden");
      await togglePinMessage(msgId, msg);
    };
    actionCard.appendChild(pinBtn);

    if (isMine) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "msg-action-btn danger";
      delBtn.textContent = "🗑️ Delete for everyone";
      delBtn.onclick = async () => {
        actionModal.classList.add("hidden");
        await deleteMessageForBoth(msgId);
      };
      actionCard.appendChild(delBtn);
    }

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "msg-action-btn";
    cancelBtn.style.color = "var(--muted)";
    cancelBtn.textContent = "Cancel";
    cancelBtn.onclick = () => actionModal.classList.add("hidden");
    actionCard.appendChild(cancelBtn);

    actionModal.classList.remove("hidden");
  }

  actionModal.onclick = (e) => {
    if (e.target === actionModal) actionModal.classList.add("hidden");
  };

  function attachBubbleActions(bubbleEl, msgId, msg) {
    bubbleEl.dataset.msgId = msgId;

    // Desktop chevron button
    const chevron = document.createElement("button");
    chevron.type = "button";
    chevron.className = "msg-chevron";
    chevron.textContent = "⌄";
    chevron.title = "Message options";
    chevron.onclick = (e) => {
      e.stopPropagation();
      openMessageActionMenu(msgId, msg);
    };
    bubbleEl.appendChild(chevron);

    // Mobile long-press support (~450ms)
    let pressTimer = null;
    bubbleEl.addEventListener("touchstart", () => {
      pressTimer = setTimeout(() => openMessageActionMenu(msgId, msg), 450);
    }, { passive: true });
    bubbleEl.addEventListener("touchend", () => clearTimeout(pressTimer));
    bubbleEl.addEventListener("touchmove", () => clearTimeout(pressTimer));
  }

  /* ---------------- ROOM BINDING ---------------- */

  function unbindRoom() {
    roomUnsubs.forEach((fn) => fn());
    roomUnsubs = [];
    currentRoomId = null;
    currentPin = null;
    clearedAt = 0;
    isMuted = false;
    iBlockedPartner = false;
    partnerBlockedMe = false;
    closeSearchBar();
    pinnedBanner.classList.add("hidden");
    blockedBanner.classList.add("hidden");
  }

  function bindRoom(partnerData) {
    unbindRoom();
    const me = getCurrentUser();
    if (!me || !partnerData) return;

    currentRoomId = getRoomId(me.userId, partnerData.userId);

    // 1. Pinned message listener
    roomUnsubs.push(
      onValue(ref(db, `chat_pins/${currentRoomId}`), (snap) => {
        currentPin = snap.exists() ? snap.val() : null;
        renderPinnedBanner();
      })
    );

    // 2. Per-user room metadata (muted, clearedAt)
    roomUnsubs.push(
      onValue(ref(db, `user_chats/${me.userId}/${partnerData.userId}`), (snap) => {
        const meta = snap.val() || {};
        isMuted = Boolean(meta.muted);
        muteLabel.textContent = isMuted ? "Unmute notifications" : "Mute notifications";
        updatePartnerSubtitle();

        const newClearedAt = meta.clearedAt || 0;
        if (newClearedAt !== clearedAt) {
          clearedAt = newClearedAt;
          if (onRoomStateChange) onRoomStateChange();
        }
      })
    );

    // 3. Block status listeners (both directions)
    roomUnsubs.push(
      onValue(ref(db, `blocks/${me.userId}/${partnerData.userId}`), (snap) => {
        iBlockedPartner = snap.exists();
        updateBlockUI();
      })
    );
    roomUnsubs.push(
      onValue(ref(db, `blocks/${partnerData.userId}/${me.userId}`), (snap) => {
        partnerBlockedMe = snap.exists();
        updateBlockUI();
      })
    );
  }

  // Soft notification tone for unmuted incoming messages
  function playNotificationTone() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.22);
    } catch (_) {}
  }

  return {
    bindRoom,
    unbindRoom,
    attachBubbleActions,
    getClearedAt: () => clearedAt,
    applySearchHighlights,
    playNotificationTone
  };
}
