import { ref, get, set, update, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db } from "./firebase-config.js";
import { compressAvatar } from "./media.js";

function defaultAvatar(label) {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(label)}&background=FF7A00&color=fff`;
}

function ensureProfileModal() {
  if (document.getElementById("profile-modal")) return;

  const wrapper = document.createElement("div");
  wrapper.innerHTML = `
    <div id="profile-modal" class="modal hidden">
      <div class="modal-content" style="max-width: 390px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h3>Edit Profile</h3>
          <button type="button" id="prof-close" class="moment-close-btn">✕</button>
        </div>

        <div class="avatar-upload" style="justify-content:center;flex-direction:column;text-align:center;margin:4px 0;">
          <img id="prof-avatar-preview" src="" alt="Profile" style="width:74px;height:74px;" />
          <div style="display:flex;gap:8px;margin-top:8px;">
            <label for="prof-photo-input" class="upload-label">Change Photo</label>
            <button type="button" id="prof-reset-photo" class="btn-secondary" style="padding:7px 12px;font-size:12.5px;">Reset</button>
          </div>
          <input type="file" id="prof-photo-input" accept="image/*" hidden />
        </div>

        <label style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:-6px;">Display Name</label>
        <input type="text" id="prof-name" maxlength="40" placeholder="Your full name" />

        <label style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:-6px;">Username (User ID)</label>
        <input type="text" id="prof-uid" maxlength="20" placeholder="letters, numbers, _" />
        <span style="font-size:11.5px;color:var(--muted);margin-top:-6px;">Used for login and starting new chats (3–20 chars).</span>

        <p id="prof-error" class="error-msg" style="margin-top:0;"></p>

        <div class="modal-actions">
          <button type="button" id="prof-cancel" class="btn-secondary">Cancel</button>
          <button type="button" id="prof-save" class="btn-primary">Save Changes</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(wrapper);
}

// Migrate all Firebase paths when a user changes their username (userId)
async function migrateUsername(oldUser, newUid, newName, newPhoto) {
  const oldUid = oldUser.userId;

  const updatedUser = {
    ...oldUser,
    userId: newUid,
    name: newName,
    photo: newPhoto
  };

  // 1. Create new user record & update mobile lookup
  await set(ref(db, `users/${newUid}`), updatedUser);
  if (oldUser.mobile) {
    await set(ref(db, `mobile_lookup/${oldUser.mobile}`), newUid);
  }

  // 2. Migrate user_chats & message rooms
  const userChatsSnap = await get(ref(db, `user_chats/${oldUid}`));
  if (userChatsSnap.exists()) {
    const chatsMap = userChatsSnap.val();
    for (const [partnerId, meta] of Object.entries(chatsMap)) {
      await set(ref(db, `user_chats/${newUid}/${partnerId}`), meta);
      await set(ref(db, `user_chats/${partnerId}/${newUid}`), meta);
      await remove(ref(db, `user_chats/${partnerId}/${oldUid}`));

      const oldRoomId = [oldUid, partnerId].sort().join("_");
      const newRoomId = [newUid, partnerId].sort().join("_");

      if (oldRoomId !== newRoomId) {
        const roomSnap = await get(ref(db, `chats/${oldRoomId}`));
        if (roomSnap.exists()) {
          const messages = roomSnap.val();
          const migratedMessages = {};
          for (const [msgId, msg] of Object.entries(messages)) {
            migratedMessages[msgId] = msg.sender === oldUid
              ? { ...msg, sender: newUid }
              : msg;
          }
          await set(ref(db, `chats/${newRoomId}`), migratedMessages);
          await remove(ref(db, `chats/${oldRoomId}`));
        }
      }
    }
    await remove(ref(db, `user_chats/${oldUid}`));
  }

  // 3. Migrate active Moments
  const momentsSnap = await get(ref(db, `moments/${oldUid}`));
  if (momentsSnap.exists()) {
    const momentsMap = momentsSnap.val();
    const migratedMoments = {};
    for (const [mId, mData] of Object.entries(momentsMap)) {
      migratedMoments[mId] = { ...mData, userId: newUid };
    }
    await set(ref(db, `moments/${newUid}`), migratedMoments);
    await remove(ref(db, `moments/${oldUid}`));
  }

  // 4. Delete old user record
  await remove(ref(db, `users/${oldUid}`));

  return updatedUser;
}

export function initProfileEditor(getCurrentUser, onProfileUpdated) {
  ensureProfileModal();

  const modal = document.getElementById("profile-modal");
  const avatarPreview = document.getElementById("prof-avatar-preview");
  const photoInput = document.getElementById("prof-photo-input");
  const resetPhotoBtn = document.getElementById("prof-reset-photo");
  const nameInput = document.getElementById("prof-name");
  const uidInput = document.getElementById("prof-uid");
  const errorEl = document.getElementById("prof-error");
  const saveBtn = document.getElementById("prof-save");

  let draftPhoto = "";

  function openProfileModal() {
    const user = getCurrentUser();
    if (!user) return;
    errorEl.textContent = "";
    draftPhoto = user.photo || defaultAvatar(user.name || user.userId);
    avatarPreview.src = draftPhoto;
    nameInput.value = user.name || user.userId;
    uidInput.value = user.userId;
    photoInput.value = "";
    modal.classList.remove("hidden");
  }

  function closeProfileModal() {
    modal.classList.add("hidden");
  }

  // Open modal when clicking profile area in sidebar header
  const profileTrigger = document.getElementById("btn-edit-profile");
  if (profileTrigger) {
    profileTrigger.onclick = openProfileModal;
  }

  document.getElementById("prof-close").onclick = closeProfileModal;
  document.getElementById("prof-cancel").onclick = closeProfileModal;

  photoInput.onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    errorEl.textContent = "";
    try {
      draftPhoto = await compressAvatar(file);
      avatarPreview.src = draftPhoto;
    } catch (err) {
      errorEl.textContent = err.message;
    }
  };

  resetPhotoBtn.onclick = () => {
    const label = nameInput.value.trim() || uidInput.value.trim() || "W";
    draftPhoto = defaultAvatar(label);
    avatarPreview.src = draftPhoto;
    photoInput.value = "";
  };

  saveBtn.onclick = async () => {
    const user = getCurrentUser();
    if (!user) return;
    errorEl.textContent = "";

    const newUid = uidInput.value.trim().toLowerCase();
    const newName = nameInput.value.trim() || newUid;
    const newPhoto = draftPhoto || defaultAvatar(newName);

    if (!/^[a-z0-9_]{3,20}$/.test(newUid)) {
      errorEl.textContent = "Username must be 3–20 chars (letters, numbers, _ only).";
      return;
    }

    const usernameChanged = newUid !== user.userId;

    try {
      saveBtn.disabled = true;
      saveBtn.textContent = usernameChanged ? "Updating username..." : "Saving...";

      if (usernameChanged) {
        const existingSnap = await get(ref(db, `users/${newUid}`));
        if (existingSnap.exists()) {
          errorEl.textContent = "This username is already taken.";
          return;
        }
        const updatedUser = await migrateUsername(user, newUid, newName, newPhoto);
        localStorage.setItem("whatsweb_uid", newUid);
        closeProfileModal();
        onProfileUpdated(updatedUser, true);
      } else {
        await update(ref(db, `users/${user.userId}`), {
          name: newName,
          photo: newPhoto
        });
        const updatedUser = { ...user, name: newName, photo: newPhoto };
        closeProfileModal();
        onProfileUpdated(updatedUser, false);
      }
    } catch (err) {
      errorEl.textContent = err.message || "Could not update profile.";
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Changes";
    }
  };
}
