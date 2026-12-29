/**
 * Untappd Friends Tracker — Interactive Frontend
 * Supports both Vercel Serverless mode (localStorage persistence + /api/lookup + /api/search)
 * and local Node server mode (/api/friends JSON persistence).
 */

const STORAGE_KEY = 'untappd_friends_tracker_v1';
const DIRECTORY_KEY = 'untappd_buddy_directory_v1';
const AUTH_TOKEN_KEY = 'untappd_oauth_token_v1';
const AUTH_USER_KEY = 'untappd_oauth_user_v1';
const AUTH_PROVIDER_KEY = 'untappd_oauth_provider_v1';
const MY_FRIENDS_KEY = 'untappd_my_friends_v1';
const SELF_AUTOADDED_KEY = 'untappd_self_autoadded_v1';
const VIEW_MODE_KEY = 'untappd_view_mode_v1';

const OAUTH_PROXIES = [
  { id: 'shoeys', label: 'Shoeys Proxy', baseUrl: 'https://utpd-oauth.craftbeers.app' },
  { id: 'wardy', label: 'Wardy Proxy', baseUrl: 'https://utpd-oauth.wardy.au' },
];

const state = {
  mode: 'serverless', // 'local' | 'serverless' (detected via /api/health)
  friends: [],
  auth: {
    token: null,
    user: null,
    provider: 'shoeys',
  },
  myFriends: [], // Authenticated user's full Untappd friends list (cached locally)
  buddyDirectory: new Map(), // lowercase username -> { username, displayName, avatar, sourceFrom }
  searchResults: [],
  searchQuery: '',
  searchLoading: false,
  selectedFriendUsername: null,
  commentTarget: null,
  sortBy: 'unique',
  filterText: '',
  viewMode: 'expanded', // 'compact' | 'expanded' | 'max'
  autoRefreshMs: 0,
  autoRefreshTimer: null,
  lastSyncedAt: null,
};

// DOM references
const el = {
  openSearchModalBtn: document.getElementById('openSearchModalBtn'),
  closeSearchModalBtn: document.getElementById('closeSearchModalBtn'),
  searchModal: document.getElementById('searchModal'),
  searchModalHint: document.getElementById('searchModalHint'),
  searchForm: document.getElementById('searchForm'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  lookupBtn: document.getElementById('lookupBtn'),
  quickAddBtn: document.getElementById('quickAddBtn'),
  lookupPreview: document.getElementById('lookupPreview'),
  rosterCountPill: document.getElementById('rosterCountPill'),
  lastSyncedLabel: document.getElementById('lastSyncedLabel'),
  filterInput: document.getElementById('filterInput'),
  sortPills: document.querySelectorAll('.sort-pill'),
  viewPills: document.querySelectorAll('.view-pill'),
  friendsScrollWindow: document.getElementById('friendsScrollWindow'),
  refreshAllBtn: document.getElementById('refreshAllBtn'),
  autoRefreshSelect: document.getElementById('autoRefreshSelect'),
  signInBtn: document.getElementById('signInBtn'),
  userAccountBtn: document.getElementById('userAccountBtn'),
  headerUserAvatar: document.getElementById('headerUserAvatar'),
  headerUserName: document.getElementById('headerUserName'),
  accountModal: document.getElementById('accountModal'),
  closeAccountModalBtn: document.getElementById('closeAccountModalBtn'),
  accountHeader: document.getElementById('accountHeader'),
  accountSyncStatus: document.getElementById('accountSyncStatus'),
  syncMyFriendsBtn: document.getElementById('syncMyFriendsBtn'),
  addSelfBtn: document.getElementById('addSelfBtn'),
  signOutBtn: document.getElementById('signOutBtn'),
  friendActionModal: document.getElementById('friendActionModal'),
  closeFriendActionBtn: document.getElementById('closeFriendActionBtn'),
  friendActionHeader: document.getElementById('friendActionHeader'),
  friendActionStats: document.getElementById('friendActionStats'),
  friendActionBeers: document.getElementById('friendActionBeers'),
  modalRefreshFriendBtn: document.getElementById('modalRefreshFriendBtn'),
  modalOpenUntappdBtn: document.getElementById('modalOpenUntappdBtn'),
  modalDeleteFriendBtn: document.getElementById('modalDeleteFriendBtn'),
  commentModal: document.getElementById('commentModal'),
  closeCommentModalBtn: document.getElementById('closeCommentModalBtn'),
  commentContext: document.getElementById('commentContext'),
  commentForm: document.getElementById('commentForm'),
  commentInput: document.getElementById('commentInput'),
  commentCharCount: document.getElementById('commentCharCount'),
  cancelCommentBtn: document.getElementById('cancelCommentBtn'),
  submitCommentBtn: document.getElementById('submitCommentBtn'),
  toastStack: document.getElementById('toastStack'),
};

const fmtNum = (n) => Number(n || 0).toLocaleString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInitials(name, username) {
  const src = (name || username || '?').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return src.slice(0, 2).toUpperCase();
}

function formatRelativeTime(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatCompactCheckinTime(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return 'Now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  const nowYear = new Date().getFullYear();
  if (d.getFullYear() === nowYear) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  const yr = String(d.getFullYear()).slice(-2);
  return `${d.toLocaleDateString(undefined, { month: 'short' })} '${yr}`;
}

function getCheckinTimestamp(friend) {
  const raw = friend?.latestCheckin?.createdAt;
  if (!raw) return 0;
  const ts = Date.parse(raw);
  return Number.isNaN(ts) ? 0 : ts;
}

function getBeerGlassLevel(dateStr) {
  if (!dateStr) return 'empty';
  const ts = Date.parse(dateStr);
  if (Number.isNaN(ts)) return 'empty';
  const diffMin = Math.max(0, (Date.now() - ts) / 60000);
  if (diffMin <= 10) return 'full';
  if (diffMin <= 60) return 'half';
  if (diffMin <= 240) return 'quarter';
  return 'empty';
}

function renderBeerGlassIcon(dateStr) {
  const level = getBeerGlassLevel(dateStr);
  let fillSvg = '';
  if (level === 'full') {
    fillSvg = `
      <polygon points="4.15,6.5 13.85,6.5 12.4,18.4 5.6,18.4" fill="#FFC000" />
      <polygon points="3.8,3.6 14.2,3.6 13.84,6.6 4.16,6.6" fill="#FFF7DC" />
    `;
  } else if (level === 'half') {
    fillSvg = `
      <polygon points="4.71,11.1 13.29,11.1 12.4,18.4 5.6,18.4" fill="#FFC000" />
      <polygon points="4.55,9.8 13.45,9.8 13.28,11.2 4.72,11.2" fill="#FFF7DC" />
    `;
  } else if (level === 'quarter') {
    fillSvg = `
      <polygon points="5.12,14.5 12.88,14.5 12.4,18.4 5.6,18.4" fill="#FFC000" />
      <polygon points="5.02,13.6 12.98,13.6 12.86,14.6 5.14,14.6" fill="#FFF7DC" />
    `;
  }

  const stroke = level === 'empty' ? 'rgba(185, 174, 156, 0.52)' : 'rgba(250, 246, 238, 0.85)';
  return `<svg class="beer-glass-icon beer-glass-${level}" viewBox="0 0 18 22" fill="none" aria-hidden="true">${fillSvg}<path d="M2.6 2.5 H15.4 L13.4 18.7 C13.3 19.3 12.8 19.7 12.2 19.7 H5.8 C5.2 19.7 4.7 19.3 4.6 18.7 L2.6 2.5 Z" stroke="${stroke}" stroke-width="1.45" stroke-linejoin="round" /><path d="M5.1 5.2 L6.1 16.6" stroke="rgba(255, 255, 255, 0.22)" stroke-width="1" stroke-linecap="round" /></svg>`;
}

function renderCapRating(rating) {
  if (rating == null || Number.isNaN(rating)) return '';
  let pips = '';
  for (let i = 1; i <= 5; i++) {
    const fill = Math.max(0, Math.min(1, rating - (i - 1)));
    const pct = Math.round(fill * 100);
    pips += `<span class="cap-pip"><span class="cap-pip-fill" style="width:${pct}%"></span></span>`;
  }
  return `<span class="cap-rating" title="Rated ${rating.toFixed(2)} / 5">${pips}<span class="cap-score">${rating.toFixed(2)}</span></span>`;
}

function showToast(message, variant = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${variant === 'error' ? 'toast-error' : variant === 'success' ? 'toast-success' : ''}`;
  toast.textContent = message;
  el.toastStack.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(6px)';
    toast.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 3400);
}

async function apiJson(url, options = {}) {
  const authHeaders = state.auth.token ? { 'x-untappd-token': state.auth.token } : {};
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...authHeaders, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.auth.token) {
      clearAuthState();
      showToast('Untappd session expired. Please sign in again.', 'error');
    }
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

/* ==========================================================================
   Optional Untappd OAuth Sign-In (Shoeys -> Wardy Proxy Failover)
   ========================================================================== */

function loadAuthState() {
  try {
    state.auth.token = localStorage.getItem(AUTH_TOKEN_KEY) || null;
    state.auth.provider = localStorage.getItem(AUTH_PROVIDER_KEY) || 'shoeys';
    const rawUser = localStorage.getItem(AUTH_USER_KEY);
    state.auth.user = rawUser ? JSON.parse(rawUser) : null;
    const rawMyFriends = localStorage.getItem(MY_FRIENDS_KEY);
    state.myFriends = rawMyFriends ? JSON.parse(rawMyFriends) : [];
    if (!Array.isArray(state.myFriends)) state.myFriends = [];
  } catch {
    state.auth = { token: null, user: null, provider: 'shoeys' };
    state.myFriends = [];
  }
  renderAuthUI();
}

function saveAuthState({ token, user, provider }) {
  state.auth = { token, user, provider: provider || 'shoeys' };
  try {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
    localStorage.setItem(AUTH_PROVIDER_KEY, state.auth.provider);
  } catch {
    // Ignore storage quota errors
  }
  renderAuthUI();
}

function clearAuthState() {
  state.auth = { token: null, user: null, provider: 'shoeys' };
  state.myFriends = [];
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_USER_KEY);
    localStorage.removeItem(AUTH_PROVIDER_KEY);
    localStorage.removeItem(MY_FRIENDS_KEY);
    localStorage.removeItem(SELF_AUTOADDED_KEY);
  } catch {
    // Ignore
  }
  renderAuthUI();
}

function isSignedIn() {
  return Boolean(state.auth.token && state.auth.user);
}

function getFriendRecentBeers(friend) {
  if (Array.isArray(friend?.recentCheckins) && friend.recentCheckins.length > 0) {
    return friend.recentCheckins.slice(0, 5);
  }
  if (friend?.latestCheckin && friend.latestCheckin.beerName) {
    return [friend.latestCheckin];
  }
  return [];
}

function renderRecentBeersHtml(friend, { showCheers = false, maxCount = 5, showHeading = true } = {}) {
  const beers = getFriendRecentBeers(friend).slice(0, maxCount);
  if (beers.length === 0) return '';
  const profileUrl = friend.profileUrl || `https://untappd.com/user/${encodeURIComponent(friend.username)}`;

  const rows = beers
    .map((b) => {
      const toasted = Boolean(b.toastedByMe);
      const count = Number(b.toastCount || 0);
      const cheersTooltip = toasted
        ? count > 0
          ? `Remove Cheers (${count})`
          : 'Remove Cheers'
        : count > 0
          ? `Send Cheers on Untappd (${count})`
          : 'Send Cheers on Untappd';
      const commented = Boolean(b.commentedByMe);
      const commentTooltip = commented
        ? 'Commented · Add another comment on Untappd'
        : 'Add a comment on Untappd';
      const actionsHtml =
        showCheers && b.id
          ? `<div class="beer-row-actions">
              <button class="cheers-btn ${toasted ? 'cheersed' : ''}" type="button" data-cheers-id="${escapeHtml(b.id)}" data-cheers-user="${escapeHtml(friend.username)}" title="${escapeHtml(cheersTooltip)}">🍻 <span>Cheers</span></button>
              <button class="comment-btn ${commented ? 'commented' : ''}" type="button" data-comment-id="${escapeHtml(b.id)}" data-comment-user="${escapeHtml(friend.username)}" title="${escapeHtml(commentTooltip)}" aria-label="${escapeHtml(commentTooltip)}">💬</button>
            </div>`
          : '';

      return `
        <div class="beer-row">
          <div class="latest-beer">
            ${b.beerLabel ? `<img class="beer-thumb" src="${escapeHtml(b.beerLabel)}" alt="" loading="lazy" />` : ''}
            <div class="beer-copy">
              <div class="beer-title">
                <a href="${escapeHtml(b.url || profileUrl)}" target="_blank" rel="noopener noreferrer">
                  ${escapeHtml(b.beerName)}
                </a>
              </div>
              <div class="beer-sub">
                ${escapeHtml([b.breweryName, b.venueName ? `@ ${b.venueName}` : '', b.servingStyle].filter(Boolean).join(' · '))}
              </div>
            </div>
          </div>
          <div class="beer-row-right">
            ${renderCapRating(b.rating)}
            ${b.createdAt ? `<span class="checkin-time">${escapeHtml(formatCompactCheckinTime(b.createdAt))}</span>` : ''}
            ${actionsHtml}
          </div>
        </div>
      `;
    })
    .join('');

  const headingHtml = showHeading
    ? `<div class="recent-beers-title">Last ${beers.length} ${beers.length === 1 ? 'Beer' : 'Beers'}</div>`
    : '';

  return `
    <div class="recent-beers-section">
      ${headingHtml}
      <div class="recent-beers-list">${rows}</div>
    </div>
  `;
}

async function handleCheersClick(checkinId, username, btnEl) {
  if (!isSignedIn()) {
    showToast('Sign in with Untappd to Cheers check-ins.', 'error');
    return;
  }
  if (!checkinId) return;

  if (btnEl) btnEl.disabled = true;
  try {
    const res = await apiJson('/api/toast', {
      method: 'POST',
      body: JSON.stringify({ checkin_id: checkinId }),
    });

    // Update check-in toast state in memory and localStorage
    for (const f of state.friends) {
      if (username && f.username.toLowerCase() !== username.toLowerCase()) continue;
      if (f.latestCheckin && String(f.latestCheckin.id) === String(checkinId)) {
        f.latestCheckin.toastedByMe = res.toasted;
        f.latestCheckin.toastCount = res.toastCount;
      }
      if (Array.isArray(f.recentCheckins)) {
        for (const c of f.recentCheckins) {
          if (String(c.id) === String(checkinId)) {
            c.toastedByMe = res.toasted;
            c.toastCount = res.toastCount;
          }
        }
      }
    }

    if (state.mode === 'serverless') {
      writeBrowserFriends(state.friends);
    }

    renderRoster();
    if (
      state.selectedFriendUsername &&
      (!username || state.selectedFriendUsername.toLowerCase() === username.toLowerCase())
    ) {
      const selected = state.friends.find(
        (f) => f.username.toLowerCase() === state.selectedFriendUsername.toLowerCase()
      );
      if (selected) renderFriendActionModal(selected);
    }

    showToast(res.toasted ? 'Cheers sent on Untappd! 🍻' : 'Removed Cheers', 'success');
  } catch (err) {
    showToast(err.message, 'error');
    if (btnEl) btnEl.disabled = false;
  }
}

function findCheckinContext(checkinId, username) {
  const targetId = String(checkinId || '');
  const friend =
    state.friends.find(
      (f) => username && f.username.toLowerCase() === String(username).toLowerCase()
    ) ||
    state.friends.find(
      (f) =>
        (f.latestCheckin && String(f.latestCheckin.id) === targetId) ||
        (Array.isArray(f.recentCheckins) &&
          f.recentCheckins.some((c) => String(c.id) === targetId))
    );

  let checkin = null;
  if (friend) {
    if (Array.isArray(friend.recentCheckins)) {
      checkin = friend.recentCheckins.find((c) => String(c.id) === targetId) || null;
    }
    if (!checkin && friend.latestCheckin && String(friend.latestCheckin.id) === targetId) {
      checkin = friend.latestCheckin;
    }
  }

  return {
    checkinId: targetId,
    username: friend?.username || username || '',
    friendName: friend?.displayName || friend?.username || username || 'Friend',
    beerName: checkin?.beerName || 'Check-in',
    breweryName: checkin?.breweryName || '',
    beerLabel: checkin?.beerLabel || '',
  };
}

function updateCommentCharCount() {
  const len = (el.commentInput?.value || '').length;
  if (el.commentCharCount) {
    el.commentCharCount.textContent = `${len} / 140`;
    el.commentCharCount.classList.toggle('near-limit', len >= 120);
  }
}

function openCommentModal(checkinId, username) {
  if (!isSignedIn()) {
    showToast('Sign in with Untappd to comment on check-ins.', 'error');
    return;
  }
  if (!checkinId) return;

  const ctx = findCheckinContext(checkinId, username);
  state.commentTarget = ctx;

  el.commentContext.innerHTML = `
    ${ctx.beerLabel ? `<img class="beer-thumb" src="${escapeHtml(ctx.beerLabel)}" alt="" />` : ''}
    <div class="comment-context-meta">
      <div class="comment-context-beer">${escapeHtml(ctx.beerName)}</div>
      <div class="comment-context-sub">${escapeHtml([ctx.breweryName, `by ${ctx.friendName}`].filter(Boolean).join(' · '))}</div>
    </div>
  `;

  el.commentInput.value = '';
  updateCommentCharCount();
  el.submitCommentBtn.disabled = false;
  el.submitCommentBtn.textContent = 'Post Comment';
  el.commentModal.classList.remove('hidden');
  setTimeout(() => {
    el.commentInput.focus();
  }, 20);
}

function closeCommentModal() {
  state.commentTarget = null;
  el.commentModal.classList.add('hidden');
}

async function handleCommentSubmit(e) {
  e.preventDefault();
  if (!state.commentTarget) return;

  const text = el.commentInput.value.trim();
  if (!text) {
    el.commentInput.focus();
    return;
  }
  if (text.length > 140) {
    showToast('Untappd comments are limited to 140 characters.', 'error');
    return;
  }

  const { checkinId, username } = state.commentTarget;
  el.submitCommentBtn.disabled = true;
  el.submitCommentBtn.textContent = 'Posting…';

  try {
    const res = await apiJson('/api/comment', {
      method: 'POST',
      body: JSON.stringify({ checkin_id: checkinId, comment: text }),
    });

    for (const f of state.friends) {
      if (username && f.username.toLowerCase() !== username.toLowerCase()) continue;
      if (f.latestCheckin && String(f.latestCheckin.id) === String(checkinId)) {
        f.latestCheckin.commentedByMe = true;
        if (res.commentCount) f.latestCheckin.commentCount = res.commentCount;
      }
      if (Array.isArray(f.recentCheckins)) {
        for (const c of f.recentCheckins) {
          if (String(c.id) === String(checkinId)) {
            c.commentedByMe = true;
            if (res.commentCount) c.commentCount = res.commentCount;
          }
        }
      }
    }

    if (state.mode === 'serverless') {
      writeBrowserFriends(state.friends);
    }

    renderRoster();
    if (
      state.selectedFriendUsername &&
      (!username || state.selectedFriendUsername.toLowerCase() === username.toLowerCase())
    ) {
      const selected = state.friends.find(
        (f) => f.username.toLowerCase() === state.selectedFriendUsername.toLowerCase()
      );
      if (selected) renderFriendActionModal(selected);
    }

    closeCommentModal();
    showToast('Comment posted on Untappd! 💬', 'success');
  } catch (err) {
    showToast(err.message, 'error');
    el.submitCommentBtn.disabled = false;
    el.submitCommentBtn.textContent = 'Post Comment';
  }
}

async function ensureLoggedInUserTracked({ force = false, silent = false } = {}) {
  if (!isSignedIn()) return false;
  const username = state.auth.user?.username;
  if (!username) return false;

  const lower = username.toLowerCase();
  const alreadyTracked = state.friends.some((f) => f.username.toLowerCase() === lower);
  if (alreadyTracked) {
    try {
      localStorage.setItem(SELF_AUTOADDED_KEY, lower);
    } catch {
      // Ignore
    }
    return false;
  }

  if (!force) {
    try {
      if (localStorage.getItem(SELF_AUTOADDED_KEY) === lower) {
        return false;
      }
    } catch {
      // Ignore
    }
  }

  try {
    if (state.mode === 'serverless') {
      const data = await apiJson(`/api/lookup?q=${encodeURIComponent(username)}&mode=api`);
      const res = upsertBrowserFriend(data.profile);
      state.friends = res.friends;
    } else {
      const data = await apiJson('/api/friends', {
        method: 'POST',
        body: JSON.stringify({ query: username }),
      });
      state.friends = data.friends || state.friends;
    }
    try {
      localStorage.setItem(SELF_AUTOADDED_KEY, lower);
    } catch {
      // Ignore
    }
    indexDiscoveredFromProfiles(state.friends);
    state.lastSyncedAt = new Date().toISOString();
    renderRoster();
    if (!silent) {
      showToast(`Added @${username} to your taplist!`, 'success');
    }
    return true;
  } catch {
    return false;
  }
}

async function autoAddMyUntappdFriends({ refreshMissingBeers = false } = {}) {
  if (!state.myFriends || state.myFriends.length === 0) return;

  const existingByLower = new Map(state.friends.map((f) => [f.username.toLowerCase(), f]));
  const toFetch = [];

  for (const f of state.myFriends) {
    if (!f?.username) continue;
    const existing = existingByLower.get(f.username.toLowerCase());
    if (!existing) {
      toFetch.push(f.username);
    } else if (
      refreshMissingBeers &&
      (!Array.isArray(existing.recentCheckins) || existing.recentCheckins.length === 0)
    ) {
      toFetch.push(f.username);
    }
  }

  if (toFetch.length === 0) return;

  const total = toFetch.length;
  let completed = 0;
  let addedCount = 0;
  const batchSize = 3;
  // Use OAuth API mode for <= 25 friends to pull all 5 beers + exact Cheersed state immediately;
  // for larger lists, use 0-quota web URLs during bulk import and upgrade to 5 beers on card click/refresh.
  const useApiMode = isSignedIn() && total <= 25;

  el.lastSyncedLabel.textContent = `Loading ${total} Untappd friends (0/${total})…`;

  for (let i = 0; i < toFetch.length; i += batchSize) {
    const chunk = toFetch.slice(i, i + batchSize);
    await Promise.allSettled(
      chunk.map(async (uname) => {
        try {
          if (state.mode === 'serverless') {
            const modeParam = useApiMode ? '&mode=api' : '';
            const data = await apiJson(`/api/lookup?q=${encodeURIComponent(uname)}${modeParam}`);
            const res = upsertBrowserFriend(data.profile);
            state.friends = res.friends;
            addedCount += 1;
          } else {
            const data = await apiJson('/api/friends', {
              method: 'POST',
              body: JSON.stringify({ query: uname }),
            });
            state.friends = data.friends || state.friends;
            addedCount += 1;
          }
        } catch {
          // Skip individual failed/unreachable profiles without interrupting the rest
        } finally {
          completed += 1;
        }
      })
    );

    indexDiscoveredFromProfiles(state.friends);
    state.lastSyncedAt = new Date().toISOString();
    renderRoster();
    el.lastSyncedLabel.textContent =
      completed < total
        ? `Loading Untappd friends (${completed}/${total})…`
        : `Synced ${state.friends.length} Untappd friends`;

    if (i + batchSize < toFetch.length) {
      await sleep(220);
    }
  }

  if (addedCount > 0) {
    showToast(`Added ${fmtNum(addedCount)} Untappd friends to your taplist!`, 'success');
  }
}

function renderAuthUI() {
  const signedIn = Boolean(state.auth.token && state.auth.user);
  el.signInBtn.classList.toggle('hidden', signedIn);
  el.userAccountBtn.classList.toggle('hidden', !signedIn);

  if (signedIn) {
    el.headerUserAvatar.src = state.auth.user.avatar || '';
    el.headerUserAvatar.alt = state.auth.user.displayName || state.auth.user.username;
    el.headerUserName.textContent = `@${state.auth.user.username}`;
  }

  if (el.searchModalHint) {
    if (signedIn && state.myFriends.length > 0) {
      el.searchModalHint.innerHTML = `Signed in as <code>@${escapeHtml(state.auth.user.username)}</code> · Instant substring search across your <strong>${fmtNum(state.myFriends.length)} Untappd friends</strong> + live web URLs.`;
    } else if (signedIn) {
      el.searchModalHint.innerHTML = `Signed in as <code>@${escapeHtml(state.auth.user.username)}</code> · Searches live web profiles and supports private friends.`;
    } else {
      el.searchModalHint.innerHTML = `Matches username variants (e.g. <code>first last</code> → <code>firstlast</code>, <code>first_last</code>, <code>first.last</code>) plus substring matches across your tracked friends' public check-in circles.`;
    }
  }
}

function renderAccountModal() {
  const u = state.auth.user;
  if (!u) return;
  const initials = getInitials(u.displayName, u.username);
  const proxyLabel = state.auth.provider === 'wardy' ? 'Wardy Proxy' : 'Shoeys Proxy';

  el.accountHeader.innerHTML = `
    <div class="avatar-frame" style="width:48px;height:48px">
      ${
        u.avatar
          ? `<img class="avatar-img" style="width:48px;height:48px" src="${escapeHtml(u.avatar)}" alt="${escapeHtml(u.displayName)}" />`
          : `<div class="avatar-fallback" style="width:48px;height:48px;font-size:0.95rem">${escapeHtml(initials)}</div>`
      }
    </div>
    <div style="min-width:0">
      <h3 id="accountModalTitle" style="margin:0;font-size:1.05rem">${escapeHtml(u.displayName || u.username)}</h3>
      <div class="friend-meta" style="margin-top:2px">
        <span class="username-link">@${escapeHtml(u.username)}</span>
        <span class="location-tag">${escapeHtml(proxyLabel)}</span>
      </div>
    </div>
  `;

  el.accountSyncStatus.innerHTML =
    state.myFriends.length > 0
      ? `<strong>${fmtNum(state.myFriends.length)} Untappd friends</strong> indexed for instant substring search in <em>Find Friends</em>. Private friends you're connected with will also sync automatically.`
      : `Your Untappd friends list hasn't been synced yet. Click <strong>Sync My Untappd Friends</strong> to enable instant substring search across all your friends.`;
}

function openAccountModal() {
  if (!state.auth.user) return;
  renderAccountModal();
  el.accountModal.classList.remove('hidden');
}

function closeAccountModal() {
  el.accountModal.classList.add('hidden');
}

async function checkProxyReachable(baseUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    await fetch(`${baseUrl}/`, { method: 'GET', mode: 'no-cors', signal: controller.signal });
    clearTimeout(timer);
    return true;
  } catch {
    return false;
  }
}

async function startUntappdSignIn() {
  el.signInBtn.disabled = true;
  const labelSpan = el.signInBtn.querySelector('span');
  if (labelSpan) labelSpan.textContent = 'Connecting…';

  try {
    let selected = OAUTH_PROXIES[0];
    for (const proxy of OAUTH_PROXIES) {
      if (await checkProxyReachable(proxy.baseUrl)) {
        selected = proxy;
        break;
      }
    }

    localStorage.setItem(AUTH_PROVIDER_KEY, selected.id);
    const nextUrl = `${window.location.origin}${window.location.pathname}`;
    const randomState = `web_${Math.random().toString(36).slice(2, 10)}`;
    const authUrl = `${selected.baseUrl}/login?next_url=${encodeURIComponent(nextUrl)}&state=${encodeURIComponent(randomState)}`;
    window.location.href = authUrl;
  } catch (err) {
    showToast(`Could not start Untappd sign-in: ${err.message}`, 'error');
    el.signInBtn.disabled = false;
    if (labelSpan) labelSpan.textContent = 'Sign In';
  }
}

async function syncAuthenticatedFriends({ silent = false, autoAdd = false } = {}) {
  if (!state.auth.token) return;
  const icon = el.syncMyFriendsBtn?.querySelector('.icon-spin-target');
  icon?.classList.add('spinning');
  if (el.syncMyFriendsBtn) el.syncMyFriendsBtn.disabled = true;

  try {
    const collected = [];
    const seen = new Set();
    let offset = 0;
    const maxPages = 8; // Up to 400 friends per sync (max 8 API calls)

    for (let page = 0; page < maxPages; page++) {
      const data = await apiJson('/api/my-friends', {
        method: 'POST',
        body: JSON.stringify({ offset, limit: 50 }),
      });

      for (const f of data.friends || []) {
        const key = f.username.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          collected.push(f);
        }
      }

      if (!data.hasMore) break;
      if (data.rateLimitRemaining !== null && data.rateLimitRemaining <= 10) {
        break;
      }
      offset = data.nextOffset;
    }

    state.myFriends = collected;
    try {
      localStorage.setItem(MY_FRIENDS_KEY, JSON.stringify(collected));
    } catch {
      // Ignore storage quota errors
    }
    renderAuthUI();
    renderAccountModal();

    if (!silent) {
      showToast(
        autoAdd
          ? `Found ${fmtNum(collected.length)} Untappd friends — adding them to your taplist…`
          : `Synced ${fmtNum(collected.length)} Untappd friends!`,
        'success'
      );
    }

    if (autoAdd) {
      await ensureLoggedInUserTracked({ force: true, silent: true });
      if (collected.length > 0) {
        await autoAddMyUntappdFriends({ refreshMissingBeers: true });
      }
    }
  } catch (err) {
    showToast(`Friends sync failed: ${err.message}`, 'error');
  } finally {
    icon?.classList.remove('spinning');
    if (el.syncMyFriendsBtn) el.syncMyFriendsBtn.disabled = false;
  }
}

async function handleOAuthCallbackIfPresent() {
  const params = new URLSearchParams(window.location.search);
  const tokenCode = params.get('token_code');
  if (!tokenCode) return;

  // Clean URL immediately so refresh never replays a one-time code
  window.history.replaceState(null, '', window.location.pathname);

  const preferred = localStorage.getItem(AUTH_PROVIDER_KEY) === 'wardy' ? 'wardy' : 'shoeys';
  const fallback = preferred === 'shoeys' ? 'wardy' : 'shoeys';
  showToast('Completing Untappd sign-in…');

  let result = null;
  try {
    result = await apiJson('/api/auth-exchange', {
      method: 'POST',
      body: JSON.stringify({ token_code: tokenCode, provider: preferred }),
    });
  } catch (firstErr) {
    try {
      result = await apiJson('/api/auth-exchange', {
        method: 'POST',
        body: JSON.stringify({ token_code: tokenCode, provider: fallback }),
      });
    } catch {
      showToast(firstErr.message, 'error');
      return;
    }
  }

  saveAuthState({
    token: result.access_token,
    user: result.user,
    provider: result.provider,
  });
  showToast(`Signed in as @${result.user.username}! Loading your friends…`, 'success');
  await syncAuthenticatedFriends({ silent: false, autoAdd: true });
}

/* ==========================================================================
   Browser localStorage Store & Quiet Buddy Circle Directory (Search-only)
   ========================================================================== */

function readBrowserFriends() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBrowserFriends(friends) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(friends));
  } catch {
    // Ignore storage quota errors
  }
  return friends;
}

function loadBuddyDirectory() {
  try {
    const raw = localStorage.getItem(DIRECTORY_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item?.username) {
            state.buddyDirectory.set(item.username.toLowerCase(), item);
          }
        }
      }
    }
  } catch {
    // Ignore
  }
}

function saveBuddyDirectory() {
  try {
    const arr = [...state.buddyDirectory.values()].slice(-500);
    localStorage.setItem(DIRECTORY_KEY, JSON.stringify(arr));
  } catch {
    // Ignore
  }
}

function indexDiscoveredFromProfiles(profiles = []) {
  let changed = false;
  for (const p of profiles) {
    if (!p?.username) continue;
    for (const b of p.discoveredFriends || []) {
      if (!b?.username) continue;
      const key = b.username.toLowerCase();
      if (!state.buddyDirectory.has(key)) {
        state.buddyDirectory.set(key, {
          username: b.username,
          displayName: b.displayName || b.username,
          avatar: b.avatar || '',
          sourceFrom: p.username,
        });
        changed = true;
      }
    }
  }
  if (changed) saveBuddyDirectory();
}

function findLocalCircleMatches(query) {
  const needle = String(query || '').trim().replace(/^@+/, '').toLowerCase();
  if (needle.length < 2) return [];

  const tokens = needle.split(/\s+/).filter(Boolean);
  const trackedSet = new Set(state.friends.map((f) => f.username.toLowerCase()));
  const seen = new Set();
  const matches = [];

  // 1. Authenticated user's real Untappd friends list (highest priority!)
  for (const f of state.myFriends || []) {
    if (!f?.username) continue;
    const key = f.username.toLowerCase();
    const hay = `${f.username} ${f.displayName || ''} ${f.location || ''}`.toLowerCase();
    if (!tokens.every((t) => hay.includes(t))) continue;
    seen.add(key);
    matches.push({
      username: f.username,
      displayName: f.displayName || f.username,
      profileUrl: f.profileUrl || `https://untappd.com/user/${encodeURIComponent(f.username)}`,
      location: f.location || '',
      avatar: f.avatar || '',
      stats: null,
      isPrivate: false,
      matchType: 'myfriend',
      matchSource: 'Your Untappd friend',
      alreadyTracked: trackedSet.has(key),
    });
  }

  // 2. Public check-in circle buddies
  for (const buddy of state.buddyDirectory.values()) {
    const key = buddy.username.toLowerCase();
    if (seen.has(key)) continue;
    const hay = `${buddy.username} ${buddy.displayName || ''}`.toLowerCase();
    const ok = tokens.every((t) => hay.includes(t));
    if (!ok) continue;

    seen.add(key);
    matches.push({
      username: buddy.username,
      displayName: buddy.displayName || buddy.username,
      profileUrl: `https://untappd.com/user/${encodeURIComponent(buddy.username)}`,
      location: '',
      avatar: buddy.avatar || '',
      stats: null,
      isPrivate: false,
      matchType: 'circle',
      matchSource: buddy.sourceFrom ? `From @${buddy.sourceFrom}'s check-ins` : 'From friend circle',
      alreadyTracked: trackedSet.has(key),
    });
  }

  // Prefer real Untappd friends first, then prefix matches, then alphabetical
  matches.sort((a, b) => {
    const aFriend = a.matchType === 'myfriend' ? 1 : 0;
    const bFriend = b.matchType === 'myfriend' ? 1 : 0;
    if (aFriend !== bFriend) return bFriend - aFriend;
    const aStarts =
      a.username.toLowerCase().startsWith(needle) ||
      a.displayName.toLowerCase().startsWith(needle);
    const bStarts =
      b.username.toLowerCase().startsWith(needle) ||
      b.displayName.toLowerCase().startsWith(needle);
    if (aStarts !== bStarts) return aStarts ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  });

  return matches.slice(0, 30);
}

function upsertBrowserFriend(profile) {
  const friends = readBrowserFriends();
  const key = profile.username.toLowerCase();
  const idx = friends.findIndex((f) => f.username.toLowerCase() === key);
  const now = new Date().toISOString();

  if (idx !== -1) {
    const existing = friends[idx];
    const prevTotal = existing.stats?.total ?? profile.stats.total;
    const prevUnique = existing.stats?.unique ?? profile.stats.unique;
    const totalDelta = profile.stats.total - prevTotal;
    const uniqueDelta = profile.stats.unique - prevUnique;

    const history = Array.isArray(existing.history) ? [...existing.history] : [];
    const lastPoint = history[history.length - 1];
    if (!lastPoint || lastPoint.total !== profile.stats.total || lastPoint.unique !== profile.stats.unique) {
      history.push({
        at: now,
        total: profile.stats.total,
        unique: profile.stats.unique,
        badges: profile.stats.badges,
      });
    }

    const updated = {
      ...existing,
      ...profile,
      addedAt: existing.addedAt || now,
      updatedAt: now,
      lastDelta: {
        total: totalDelta > 0 ? totalDelta : (existing.lastDelta?.total || 0),
        unique: uniqueDelta > 0 ? uniqueDelta : (existing.lastDelta?.unique || 0),
        recordedAt: totalDelta > 0 || uniqueDelta > 0 ? now : (existing.lastDelta?.recordedAt || null),
      },
      history: history.slice(-30),
    };
    friends[idx] = updated;
    writeBrowserFriends(friends);
    return { saved: updated, friends };
  }

  const created = {
    ...profile,
    addedAt: now,
    updatedAt: now,
    lastDelta: { total: 0, unique: 0, recordedAt: null },
    history: [
      {
        at: now,
        total: profile.stats.total,
        unique: profile.stats.unique,
        badges: profile.stats.badges,
      },
    ],
  };
  friends.push(created);
  writeBrowserFriends(friends);
  return { saved: created, friends };
}

function removeBrowserFriend(username) {
  const key = username.toLowerCase();
  const next = readBrowserFriends().filter((f) => f.username.toLowerCase() !== key);
  writeBrowserFriends(next);
  return next;
}

/* ==========================================================================
   Modal Management
   ========================================================================== */

function openSearchModal() {
  el.searchModal.classList.remove('hidden');
  setTimeout(() => {
    el.searchInput.focus();
  }, 20);
}

function closeSearchModal() {
  el.searchModal.classList.add('hidden');
}

function renderFriendActionModal(friend) {
  if (!friend) return;
  const initials = getInitials(friend.displayName, friend.username);
  const profileUrl = friend.profileUrl || `https://untappd.com/user/${encodeURIComponent(friend.username)}`;

  el.friendActionHeader.innerHTML = `
    <div class="avatar-frame" style="width:48px;height:48px">
      ${
        friend.avatar
          ? `<img class="avatar-img" style="width:48px;height:48px" src="${escapeHtml(friend.avatar)}" alt="${escapeHtml(friend.displayName)}" />`
          : `<div class="avatar-fallback" style="width:48px;height:48px;font-size:0.95rem">${escapeHtml(initials)}</div>`
      }
      ${friend.flair ? `<img class="avatar-flair" style="width:18px;height:18px" src="${escapeHtml(friend.flair)}" alt="" aria-hidden="true" />` : ''}
    </div>
    <div style="min-width:0">
      <h3 id="friendActionTitle" style="margin:0;font-size:1.05rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(friend.displayName || friend.username)}</h3>
      <div class="friend-meta" style="margin-top:2px">
        <span class="username-link">@${escapeHtml(friend.username)}</span>
        ${friend.location ? `<span class="location-tag">${escapeHtml(friend.location)}</span>` : ''}
      </div>
    </div>
  `;

  const modalLastShort = formatCompactCheckinTime(friend.latestCheckin?.createdAt);
  const modalLastTitle = friend.latestCheckin?.createdAt
    ? `${friend.latestCheckin.beerName ? `${friend.latestCheckin.beerName} · ` : ''}${friend.latestCheckin.createdAt}`
    : 'No recent public check-in';

  el.friendActionStats.innerHTML = `
    <div class="stat-box ${state.sortBy === 'unique' ? 'stat-box-active' : ''}">
      <span class="stat-num">${fmtNum(friend.stats?.unique)}</span>
      <span class="stat-lbl">Unique</span>
    </div>
    <div class="stat-box ${state.sortBy === 'total' ? 'stat-box-active' : ''}">
      <span class="stat-num">${fmtNum(friend.stats?.total)}</span>
      <span class="stat-lbl">Total</span>
    </div>
    <div class="stat-box ${state.sortBy === 'badges' ? 'stat-box-active' : ''}">
      <span class="stat-num">${fmtNum(friend.stats?.badges)}</span>
      <span class="stat-lbl">Badges</span>
    </div>
    <div class="stat-box ${state.sortBy === 'last' ? 'stat-box-active' : ''}" title="${escapeHtml(modalLastTitle)}">
      <span class="stat-num stat-num-time">${renderBeerGlassIcon(friend.latestCheckin?.createdAt)}<span>${escapeHtml(modalLastShort)}</span></span>
      <span class="stat-lbl">Last Beer</span>
    </div>
  `;

  el.modalOpenUntappdBtn.href = profileUrl;

  // Show friend's last 5 beers with Cheers buttons inside modal when logged in
  if (el.friendActionBeers) {
    const beersHtml = isSignedIn() ? renderRecentBeersHtml(friend, { showCheers: true }) : '';
    if (beersHtml) {
      el.friendActionBeers.innerHTML = beersHtml;
      el.friendActionBeers.classList.remove('hidden');
    } else {
      el.friendActionBeers.innerHTML = '';
      el.friendActionBeers.classList.add('hidden');
    }
  }
}

function openFriendActionModal(username) {
  const friend = state.friends.find((f) => f.username.toLowerCase() === String(username || '').toLowerCase());
  if (!friend) return;
  state.selectedFriendUsername = friend.username;
  renderFriendActionModal(friend);
  el.friendActionModal.classList.remove('hidden');

  // When signed in, if this friend has fewer than 5 beers cached (e.g. from 0-quota web scrape),
  // lazily fetch all 5 beers + exact Cheersed state in the background!
  const beersCount = Array.isArray(friend.recentCheckins) ? friend.recentCheckins.length : 0;
  if (isSignedIn() && beersCount < 5 && (friend.stats?.total || 0) > beersCount) {
    refreshSingleFriend(friend.username, null, { silent: true });
  }
}

function closeFriendActionModal() {
  state.selectedFriendUsername = null;
  el.friendActionModal.classList.add('hidden');
}

/* ==========================================================================
   Rendering: Summary KPIs & Scrolling Roster Window
   ========================================================================== */

function computeRankedFriends() {
  const sorted = [...state.friends].sort((a, b) => {
    if (state.sortBy === 'total') return (b.stats?.total || 0) - (a.stats?.total || 0);
    if (state.sortBy === 'badges') return (b.stats?.badges || 0) - (a.stats?.badges || 0);
    if (state.sortBy === 'last') return getCheckinTimestamp(b) - getCheckinTimestamp(a);
    return (b.stats?.unique || 0) - (a.stats?.unique || 0);
  });

  const q = state.filterText.trim().toLowerCase();
  return sorted
    .map((f, idx) => ({ friend: f, rank: idx + 1 }))
    .filter(({ friend }) => {
      if (!q) return true;
      const hay = [
        friend.displayName,
        friend.username,
        friend.location,
        friend.latestCheckin?.beerName,
        friend.latestCheckin?.breweryName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
}

function renderFriendCard(friend, rank) {
  const total = friend.stats?.total || 0;
  const unique = friend.stats?.unique || 0;
  const badges = friend.stats?.badges || 0;
  const uniquePct = total > 0 ? Math.min(100, Math.round((unique / total) * 100)) : 0;
  const deltaUnique = friend.lastDelta?.unique || 0;
  const deltaTotal = friend.lastDelta?.total || 0;

  const medalClass = rank === 1 ? 'medal-1' : rank === 2 ? 'medal-2' : rank === 3 ? 'medal-3' : '';
  const initials = getInitials(friend.displayName, friend.username);
  const profileUrl = friend.profileUrl || `https://untappd.com/user/${encodeURIComponent(friend.username)}`;

  const latest = friend.latestCheckin;
  const lastCheckinShort = formatCompactCheckinTime(latest?.createdAt);
  const lastCheckinTooltip = latest?.createdAt
    ? `${latest.beerName ? `${latest.beerName} · ` : ''}${latest.createdAt}`
    : 'No recent public check-in';
  const signedIn = isSignedIn();
  let beersFooterHtml = '';
  if (state.viewMode === 'max') {
    beersFooterHtml = renderRecentBeersHtml(friend, {
      showCheers: signedIn,
      maxCount: 5,
      showHeading: true,
    });
  } else if (state.viewMode === 'expanded') {
    beersFooterHtml = signedIn
      ? renderRecentBeersHtml(friend, { showCheers: true, maxCount: 1, showHeading: false })
      : latest && latest.beerName
        ? `
          <div class="latest-checkin">
            <div class="latest-beer">
              ${latest.beerLabel ? `<img class="beer-thumb" src="${escapeHtml(latest.beerLabel)}" alt="" loading="lazy" />` : ''}
              <div class="beer-copy">
                <div class="beer-title">
                  <a href="${escapeHtml(latest.url || profileUrl)}" target="_blank" rel="noopener noreferrer">
                    ${escapeHtml(latest.beerName)}
                  </a>
                </div>
                <div class="beer-sub">
                  ${escapeHtml([latest.breweryName, latest.venueName ? `@ ${latest.venueName}` : '', latest.servingStyle].filter(Boolean).join(' · '))}
                </div>
              </div>
            </div>
            <div class="latest-meta">
              ${renderCapRating(latest.rating)}
              ${latest.createdAt ? `<span class="checkin-time">${escapeHtml(formatRelativeTime(latest.createdAt))}</span>` : ''}
            </div>
          </div>
        `
        : '';
  }

  return `
    <article class="friend-card ${rank === 1 ? 'rank-1' : ''}" data-username="${escapeHtml(friend.username)}" tabindex="0" role="button" aria-label="Options for ${escapeHtml(friend.displayName || friend.username)}">
      ${friend.coverPhoto ? `<div class="friend-cover-bg" style="background-image:url('${escapeHtml(friend.coverPhoto)}')"></div>` : ''}
      <div class="friend-card-main">
        <div class="rank-badge ${medalClass}" title="Rank #${rank}">#${rank}</div>

        <div class="friend-identity">
          <div class="avatar-frame">
            ${
              friend.avatar
                ? `<img class="avatar-img" src="${escapeHtml(friend.avatar)}" alt="${escapeHtml(friend.displayName)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
                   <div class="avatar-fallback" style="display:none">${escapeHtml(initials)}</div>`
                : `<div class="avatar-fallback">${escapeHtml(initials)}</div>`
            }
            ${friend.flair ? `<img class="avatar-flair" src="${escapeHtml(friend.flair)}" alt="" aria-hidden="true" />` : ''}
          </div>
          <div class="identity-text">
            <div class="friend-name-row">
              <h3 class="friend-name" title="${escapeHtml(friend.displayName)}">${escapeHtml(friend.displayName || friend.username)}</h3>
              ${friend.isPrivate ? '<span class="private-pill">Private</span>' : ''}
            </div>
            <div class="friend-meta">
              <a class="username-link" href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer">@${escapeHtml(friend.username)}</a>
              ${friend.location ? `<span class="location-tag">${escapeHtml(friend.location)}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="stats-col">
          <div class="stats-strip">
            <div class="stat-box ${state.sortBy === 'unique' ? 'stat-box-active' : ''}">
              ${deltaUnique > 0 ? `<span class="delta-badge" title="New unique beers since previous sync">+${fmtNum(deltaUnique)}</span>` : ''}
              <span class="stat-num">${fmtNum(unique)}</span>
              <span class="stat-lbl">Unique</span>
            </div>
            <div class="stat-box ${state.sortBy === 'total' ? 'stat-box-active' : ''}">
              ${deltaTotal > 0 ? `<span class="delta-badge" title="New check-ins since previous sync">+${fmtNum(deltaTotal)}</span>` : ''}
              <span class="stat-num">${fmtNum(total)}</span>
              <span class="stat-lbl">Total</span>
            </div>
            <div class="stat-box ${state.sortBy === 'badges' ? 'stat-box-active' : ''}">
              <span class="stat-num">${fmtNum(badges)}</span>
              <span class="stat-lbl">Badges</span>
            </div>
            <div class="stat-box ${state.sortBy === 'last' ? 'stat-box-active' : ''}" title="${escapeHtml(lastCheckinTooltip)}">
              <span class="stat-num stat-num-time">${renderBeerGlassIcon(latest?.createdAt)}<span>${escapeHtml(lastCheckinShort)}</span></span>
              <span class="stat-lbl">Last Beer</span>
            </div>
          </div>
          <div class="ratio-wrap" title="${uniquePct}% of check-ins are unique beers">
            <div class="ratio-track"><div class="ratio-fill" style="width:${uniquePct}%"></div></div>
            <span class="ratio-text mono">${uniquePct}% unique</span>
          </div>
        </div>
      </div>
      ${beersFooterHtml}
    </article>
  `;
}

function renderRoster() {
  el.rosterCountPill.textContent = fmtNum(state.friends.length);
  el.friendsScrollWindow.classList.toggle('view-compact', state.viewMode === 'compact');
  el.friendsScrollWindow.classList.toggle('view-max', state.viewMode === 'max');
  el.viewPills.forEach((p) => p.classList.toggle('active', p.dataset.view === state.viewMode));

  if (state.friends.length === 0) {
    el.lastSyncedLabel.textContent = 'Ready to track';
    el.friendsScrollWindow.innerHTML = `
      <div class="empty-state">
        <div class="empty-emblem" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M17 11h1a3 3 0 0 1 0 6h-1" />
            <path d="M9 12v6" />
            <path d="M13 12v6" />
            <path d="M14 7.5c-1 0-1.44.5-3 .5s-2-.5-3-.5-1.72.5-2.5.5a2.5 2.5 0 0 1 0-5c.78 0 1.57.5 2.5.5S9.44 2 11 2s2 1.5 3 1.5 1.72-.5 2.5-.5a2.5 2.5 0 0 1 0 5c-.78 0-1.5-.5-2.5-.5Z" />
            <path d="M5 8v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8" />
          </svg>
        </div>
        <h3>Your Taplist is Empty</h3>
        <p>
          Click <strong>Find Friends</strong> to search Untappd members by name, username, or profile URL
          and track their avatars and check-in stats here.
        </p>
        <div class="empty-actions">
          <button id="emptyFindFriendsBtn" class="btn btn-primary" type="button">+ Find Friends</button>
        </div>
      </div>
    `;
    document.getElementById('emptyFindFriendsBtn')?.addEventListener('click', () => openSearchModal());
    return;
  }

  const ranked = computeRankedFriends();
  if (ranked.length === 0) {
    el.friendsScrollWindow.innerHTML = `
      <div class="empty-state">
        <h3>No matching friends</h3>
        <p>No tracked friends match "<strong>${escapeHtml(state.filterText)}</strong>".</p>
      </div>
    `;
    return;
  }

  el.friendsScrollWindow.innerHTML = ranked
    .map(({ friend, rank }) => renderFriendCard(friend, rank))
    .join('');

  if (state.lastSyncedAt) {
    el.lastSyncedLabel.textContent = `Last synced ${formatRelativeTime(state.lastSyncedAt)}`;
  } else {
    el.lastSyncedLabel.textContent = `Tracking ${state.friends.length} Untappd ${state.friends.length === 1 ? 'member' : 'members'}`;
  }
}

/* ==========================================================================
   Multi-Result Substring Search inside Find Friends Modal
   ========================================================================== */

function mergeSearchResults(liveResults = [], localMatches = []) {
  const trackedSet = new Set(state.friends.map((f) => f.username.toLowerCase()));
  const seen = new Set();
  const merged = [];

  for (const r of [...liveResults, ...localMatches]) {
    if (!r?.username) continue;
    const key = r.username.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      ...r,
      alreadyTracked: trackedSet.has(key),
    });
  }
  return merged;
}

function renderSearchResults({ liveChecked = false } = {}) {
  const results = state.searchResults;

  if (!state.searchLoading && results.length === 0 && !liveChecked) {
    el.lookupPreview.classList.add('hidden');
    return;
  }

  el.lookupPreview.className = 'lookup-preview';

  const loadingBanner = state.searchLoading
    ? `<div class="search-inline-status"><div class="spinner-ring"></div><span>Checking live Untappd profile variants for "${escapeHtml(state.searchQuery)}"…</span></div>`
    : '';

  if (results.length === 0 && !state.searchLoading) {
    el.lookupPreview.innerHTML = `
      <div style="font-size:0.88rem;color:var(--untappd-wheat)">
        No Untappd profiles matched "<strong>${escapeHtml(state.searchQuery)}</strong>".
        Try an exact Untappd username or paste a full <code>untappd.com/user/...</code> link.
      </div>
    `;
    return;
  }

  const headHtml =
    results.length > 0
      ? `
        <div class="search-results-head">
          <span class="search-results-count">${results.length} ${results.length === 1 ? 'match' : 'matches'}</span>
          <span>${liveChecked ? 'Live Untappd profiles &amp; friend circle' : 'Instant circle matches · press Search for live web lookup'}</span>
        </div>
      `
      : '';

  const rowsHtml = results
    .map((r, idx) => {
      const initials = getInitials(r.displayName, r.username);
      const isHighlighted = r.matchType === 'exact' || r.matchType === 'variant' || r.matchType === 'myfriend';
      const badgeLabel =
        r.matchType === 'exact'
          ? 'Exact'
          : r.matchType === 'myfriend'
            ? 'Your Friend'
            : r.matchType === 'variant'
              ? 'Live Match'
              : 'Circle';
      const statsHtml = r.stats
        ? `
          <div class="search-result-stats">
            <span class="mini-stat-pill"><strong>${fmtNum(r.stats.unique)}</strong> unique</span>
            <span class="mini-stat-pill">${fmtNum(r.stats.total)} total</span>
          </div>
        `
        : '';

      return `
        <div class="search-result-row">
          <div class="search-result-user">
            <div class="avatar-frame" style="width:42px;height:42px">
              ${
                r.avatar
                  ? `<img class="avatar-img" style="width:42px;height:42px" src="${escapeHtml(r.avatar)}" alt="${escapeHtml(r.displayName)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
                     <div class="avatar-fallback" style="width:42px;height:42px;font-size:0.85rem;display:none">${escapeHtml(initials)}</div>`
                  : `<div class="avatar-fallback" style="width:42px;height:42px;font-size:0.85rem">${escapeHtml(initials)}</div>`
              }
            </div>
            <div class="search-result-info">
              <div class="search-result-name-line">
                <span class="search-result-name">${escapeHtml(r.displayName || r.username)}</span>
                <span class="match-badge ${isHighlighted ? '' : 'circle'}">${badgeLabel}</span>
                ${r.isPrivate ? '<span class="private-pill">Private</span>' : ''}
              </div>
              <div class="friend-meta" style="margin-top:2px">
                <a class="username-link" href="${escapeHtml(r.profileUrl)}" target="_blank" rel="noopener noreferrer">@${escapeHtml(r.username)}</a>
                <span class="location-tag">${escapeHtml(r.location || r.matchSource || '')}</span>
              </div>
            </div>
          </div>
          ${statsHtml}
          <button
            class="btn ${r.alreadyTracked ? 'btn-secondary' : 'btn-primary'}"
            type="button"
            data-add-result-idx="${idx}"
          >
            ${r.alreadyTracked ? 'Update' : '+ Add'}
          </button>
        </div>
      `;
    })
    .join('');

  el.lookupPreview.innerHTML = `${loadingBanner}${headHtml}<div class="search-results-list">${rowsHtml}</div>`;
}

async function handleMultiSearch(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) return;

  // Comma-separated batch quick add
  if (/[\n,;]/.test(trimmed)) {
    const ok = await addFriendsByQuery(trimmed);
    if (ok) closeSearchModal();
    return;
  }

  state.searchQuery = trimmed;
  const localMatches = findLocalCircleMatches(trimmed);
  state.searchResults = mergeSearchResults([], localMatches);
  state.searchLoading = true;
  el.lookupBtn.disabled = true;
  renderSearchResults({ liveChecked: false });

  try {
    const data = await apiJson(`/api/search?q=${encodeURIComponent(trimmed)}`);
    const liveResults = data.results || [];
    // Quietly index buddies from any matched live profiles for future modal searches
    indexDiscoveredFromProfiles(liveResults);
    const refreshedLocal = findLocalCircleMatches(trimmed);
    state.searchResults = mergeSearchResults(liveResults, refreshedLocal);
  } catch (err) {
    if (state.searchResults.length === 0) {
      el.lookupPreview.className = 'lookup-preview error';
      el.lookupPreview.textContent = err.message;
      state.searchLoading = false;
      el.lookupBtn.disabled = false;
      return;
    }
    showToast(err.message, 'error');
  } finally {
    state.searchLoading = false;
    el.lookupBtn.disabled = false;
  }

  renderSearchResults({ liveChecked: true });
}

async function addFromSearchResult(index, btnEl) {
  const item = state.searchResults[index];
  if (!item) return;

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Adding…';
  }

  try {
    // If we already have full live stats from /api/search and we're in serverless mode, save directly!
    if (state.mode === 'serverless' && item.stats) {
      const { saved, friends } = upsertBrowserFriend(item);
      state.friends = friends;
      state.lastSyncedAt = new Date().toISOString();
      indexDiscoveredFromProfiles([saved]);
      renderRoster();
      showToast(`Tracking ${saved.displayName || saved.username}`, 'success');
    } else {
      const ok = await addFriendsByQuery(item.username, { clearInput: false });
      if (!ok) {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.textContent = item.alreadyTracked ? 'Update' : '+ Add';
        }
        return;
      }
    }

    item.alreadyTracked = true;
    if (btnEl) {
      btnEl.className = 'btn btn-secondary';
      btnEl.textContent = 'Added ✓';
      btnEl.disabled = false;
    }
  } catch (err) {
    showToast(err.message, 'error');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = '+ Add';
    }
  }
}

async function addFriendsByQuery(query, { clearInput = true } = {}) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return false;

  el.quickAddBtn.disabled = true;
  el.lookupBtn.disabled = true;
  try {
    if (state.mode === 'serverless') {
      const inputs = trimmed
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const added = [];
      const errors = [];

      for (let i = 0; i < inputs.length; i++) {
        if (i > 0) await sleep(250);
        try {
          const data = await apiJson(`/api/lookup?q=${encodeURIComponent(inputs[i])}`);
          const { saved, friends } = upsertBrowserFriend(data.profile);
          state.friends = friends;
          added.push(saved);
        } catch (err) {
          errors.push({ input: inputs[i], error: err.message });
        }
      }

      if (added.length === 0 && errors.length > 0) {
        throw new Error(errors[0].error);
      }

      indexDiscoveredFromProfiles(added);
      state.lastSyncedAt = new Date().toISOString();
      renderRoster();
      showToast(`Tracking ${added.map((f) => f.displayName || f.username).join(', ')}`, 'success');
      if (errors.length) {
        showToast(`Could not add: ${errors.map((e) => e.input).join(', ')}`, 'error');
      }
    } else {
      const data = await apiJson('/api/friends', {
        method: 'POST',
        body: JSON.stringify({ query: trimmed }),
      });
      state.friends = data.friends || [];
      indexDiscoveredFromProfiles(state.friends);
      state.lastSyncedAt = new Date().toISOString();
      renderRoster();

      const names = (data.added || []).map((f) => f.displayName || f.username).join(', ');
      if (names) showToast(`Tracking ${names}`, 'success');
      if (data.errors?.length) {
        showToast(`Could not add: ${data.errors.map((e) => e.input).join(', ')}`, 'error');
      }
    }

    if (clearInput) {
      el.searchInput.value = '';
      el.clearSearchBtn.classList.add('hidden');
    }
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  } finally {
    el.quickAddBtn.disabled = false;
    el.lookupBtn.disabled = false;
  }
}

async function refreshSingleFriend(username, btnEl, { silent = false } = {}) {
  const svg = btnEl?.querySelector('svg');
  svg?.classList.add('spinning');
  if (btnEl) btnEl.disabled = true;

  try {
    let updatedFriend;
    if (state.mode === 'serverless') {
      const modeParam = isSignedIn() ? '&mode=api' : '';
      const data = await apiJson(`/api/lookup?q=${encodeURIComponent(username)}${modeParam}`);
      const res = upsertBrowserFriend(data.profile);
      state.friends = res.friends;
      updatedFriend = res.saved;
    } else {
      const data = await apiJson(`/api/friends/${encodeURIComponent(username)}/refresh`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      state.friends = data.friends || [];
      updatedFriend = data.friend;
    }

    indexDiscoveredFromProfiles([updatedFriend]);
    state.lastSyncedAt = new Date().toISOString();
    renderRoster();
    if (
      state.selectedFriendUsername &&
      updatedFriend?.username &&
      state.selectedFriendUsername.toLowerCase() === updatedFriend.username.toLowerCase()
    ) {
      renderFriendActionModal(updatedFriend);
    }
    if (!silent) {
      const deltaUnique = updatedFriend?.lastDelta?.unique || 0;
      const deltaTotal = updatedFriend?.lastDelta?.total || 0;
      showToast(
        deltaUnique > 0
          ? `${updatedFriend.displayName} updated (+${deltaUnique} new unique!)`
          : deltaTotal > 0
            ? `${updatedFriend.displayName} updated (+${deltaTotal} new check-ins!)`
            : `${updatedFriend.displayName} is up to date (${fmtNum(updatedFriend.stats?.unique)} unique)`,
        'success'
      );
    }
  } catch (err) {
    if (!silent) {
      showToast(`Refresh failed for @${username}: ${err.message}`, 'error');
    }
  } finally {
    svg?.classList.remove('spinning');
    if (btnEl) btnEl.disabled = false;
  }
}

async function refreshAllFriends() {
  if (state.friends.length === 0) {
    showToast('Add at least one friend first.');
    return;
  }
  const icon = el.refreshAllBtn.querySelector('.icon-spin-target');
  icon?.classList.add('spinning');
  el.refreshAllBtn.disabled = true;

  try {
    let refreshedCount = 0;
    const errors = [];

    if (state.mode === 'serverless') {
      const list = [...state.friends];
      const modeParam = isSignedIn() && list.length <= 25 ? '&mode=api' : '';
      for (let i = 0; i < list.length; i++) {
        if (i > 0) await sleep(350);
        try {
          const data = await apiJson(`/api/lookup?q=${encodeURIComponent(list[i].username)}${modeParam}`);
          const res = upsertBrowserFriend(data.profile);
          state.friends = res.friends;
          refreshedCount += 1;
        } catch (err) {
          errors.push({ username: list[i].username, error: err.message });
        }
      }
    } else {
      const data = await apiJson('/api/friends/refresh-all', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      state.friends = data.friends || [];
      refreshedCount = data.refreshedCount || 0;
      if (data.errors?.length) errors.push(...data.errors);
    }

    indexDiscoveredFromProfiles(state.friends);
    state.lastSyncedAt = new Date().toISOString();
    renderRoster();
    showToast(
      `Refreshed ${refreshedCount} friend${refreshedCount === 1 ? '' : 's'} from untappd.com`,
      'success'
    );
    if (errors.length) {
      showToast(`${errors.length} profile(s) could not be updated.`, 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    icon?.classList.remove('spinning');
    el.refreshAllBtn.disabled = false;
  }
}

async function removeFriend(username) {
  try {
    if (state.mode === 'serverless') {
      state.friends = removeBrowserFriend(username);
    } else {
      const data = await apiJson(`/api/friends/${encodeURIComponent(username)}`, {
        method: 'DELETE',
      });
      state.friends = data.friends || [];
    }
    renderRoster();
    showToast(`Removed @${username}`);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ==========================================================================
   Event Wiring & Initialization
   ========================================================================== */

el.openSearchModalBtn.addEventListener('click', () => openSearchModal());
el.closeSearchModalBtn.addEventListener('click', closeSearchModal);
el.searchModal.addEventListener('click', (e) => {
  if (e.target === el.searchModal) closeSearchModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!el.commentModal.classList.contains('hidden')) closeCommentModal();
    else if (!el.accountModal.classList.contains('hidden')) closeAccountModal();
    else if (!el.friendActionModal.classList.contains('hidden')) closeFriendActionModal();
    else if (!el.searchModal.classList.contains('hidden')) closeSearchModal();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearchModal();
  }
});

el.signInBtn.addEventListener('click', startUntappdSignIn);
el.userAccountBtn.addEventListener('click', openAccountModal);
el.closeAccountModalBtn.addEventListener('click', closeAccountModal);
el.accountModal.addEventListener('click', (e) => {
  if (e.target === el.accountModal) closeAccountModal();
});
el.syncMyFriendsBtn.addEventListener('click', async () => {
  closeAccountModal();
  await syncAuthenticatedFriends({ silent: false, autoAdd: true });
});
el.addSelfBtn.addEventListener('click', async () => {
  if (!state.auth.user?.username) return;
  closeAccountModal();
  await addFriendsByQuery(state.auth.user.username, { clearInput: false });
});
el.signOutBtn.addEventListener('click', () => {
  clearAuthState();
  closeAccountModal();
  renderRoster();
  showToast('Signed out of Untappd');
});

el.closeFriendActionBtn.addEventListener('click', closeFriendActionModal);
el.friendActionModal.addEventListener('click', (e) => {
  if (e.target === el.friendActionModal) closeFriendActionModal();
});

el.modalRefreshFriendBtn.addEventListener('click', async () => {
  if (!state.selectedFriendUsername) return;
  await refreshSingleFriend(state.selectedFriendUsername, el.modalRefreshFriendBtn);
});

el.modalDeleteFriendBtn.addEventListener('click', async () => {
  if (!state.selectedFriendUsername) return;
  const target = state.selectedFriendUsername;
  closeFriendActionModal();
  await removeFriend(target);
});

el.searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  handleMultiSearch(el.searchInput.value);
});

el.quickAddBtn.addEventListener('click', async () => {
  if (!el.searchInput.value.trim()) {
    el.searchInput.focus();
    return;
  }
  el.lookupPreview.classList.add('hidden');
  const ok = await addFriendsByQuery(el.searchInput.value);
  if (ok) closeSearchModal();
});

// Instant substring matches from tracked circle while typing in the search modal
el.searchInput.addEventListener('input', () => {
  const val = el.searchInput.value;
  el.clearSearchBtn.classList.toggle('hidden', !val);
  state.searchQuery = val.trim();
  const localMatches = findLocalCircleMatches(val);
  state.searchResults = mergeSearchResults([], localMatches);
  renderSearchResults({ liveChecked: false });
});

el.clearSearchBtn.addEventListener('click', () => {
  el.searchInput.value = '';
  el.clearSearchBtn.classList.add('hidden');
  state.searchQuery = '';
  state.searchResults = [];
  el.lookupPreview.classList.add('hidden');
  el.searchInput.focus();
});

el.lookupPreview.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-add-result-idx]');
  if (!btn) return;
  addFromSearchResult(Number(btn.dataset.addResultIdx), btn);
});

el.filterInput.addEventListener('input', () => {
  state.filterText = el.filterInput.value;
  renderRoster();
});

el.sortPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    state.sortBy = pill.dataset.sort;
    el.sortPills.forEach((p) => p.classList.toggle('active', p === pill));
    renderRoster();
  });
});

el.viewPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    const mode = pill.dataset.view;
    if (!['compact', 'expanded', 'max'].includes(mode)) return;
    state.viewMode = mode;
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {
      // Ignore
    }
    renderRoster();
  });
});

el.friendsScrollWindow.addEventListener('click', (e) => {
  const cheersBtn = e.target.closest('[data-cheers-id]');
  if (cheersBtn) {
    e.stopPropagation();
    handleCheersClick(cheersBtn.dataset.cheersId, cheersBtn.dataset.cheersUser, cheersBtn);
    return;
  }
  const commentBtn = e.target.closest('[data-comment-id]');
  if (commentBtn) {
    e.stopPropagation();
    openCommentModal(commentBtn.dataset.commentId, commentBtn.dataset.commentUser);
    return;
  }
  if (e.target.closest('a')) return;
  const card = e.target.closest('.friend-card[data-username]');
  if (card) {
    openFriendActionModal(card.dataset.username);
  }
});

el.friendActionBeers?.addEventListener('click', (e) => {
  const cheersBtn = e.target.closest('[data-cheers-id]');
  if (cheersBtn) {
    e.stopPropagation();
    handleCheersClick(cheersBtn.dataset.cheersId, cheersBtn.dataset.cheersUser, cheersBtn);
    return;
  }
  const commentBtn = e.target.closest('[data-comment-id]');
  if (commentBtn) {
    e.stopPropagation();
    openCommentModal(commentBtn.dataset.commentId, commentBtn.dataset.commentUser);
  }
});

el.closeCommentModalBtn.addEventListener('click', closeCommentModal);
el.cancelCommentBtn.addEventListener('click', closeCommentModal);
el.commentModal.addEventListener('click', (e) => {
  if (e.target === el.commentModal) closeCommentModal();
});
el.commentInput.addEventListener('input', updateCommentCharCount);
el.commentInput.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    el.commentForm.requestSubmit();
  }
});
el.commentForm.addEventListener('submit', handleCommentSubmit);

el.friendsScrollWindow.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (e.target.closest('a')) return;
  const card = e.target.closest('.friend-card[data-username]');
  if (card) {
    e.preventDefault();
    openFriendActionModal(card.dataset.username);
  }
});

el.refreshAllBtn.addEventListener('click', refreshAllFriends);

el.autoRefreshSelect.addEventListener('change', () => {
  const ms = Number(el.autoRefreshSelect.value || 0);
  state.autoRefreshMs = ms;
  if (state.autoRefreshTimer) {
    clearInterval(state.autoRefreshTimer);
    state.autoRefreshTimer = null;
  }
  if (ms > 0) {
    state.autoRefreshTimer = setInterval(refreshAllFriends, ms);
    showToast(`Auto-refresh set to every ${ms / 60000} minutes`);
  }
});

// Boot: detect local vs Vercel serverless mode
async function init() {
  try {
    const savedMode = localStorage.getItem(VIEW_MODE_KEY);
    if (savedMode && ['compact', 'expanded', 'max'].includes(savedMode)) {
      state.viewMode = savedMode;
    }
  } catch {
    // Ignore
  }
  loadBuddyDirectory();
  loadAuthState();

  try {
    const health = await apiJson('/api/health');
    state.mode = health.mode === 'local' ? 'local' : 'serverless';
  } catch {
    state.mode = 'serverless';
  }

  try {
    if (state.mode === 'local') {
      const data = await apiJson('/api/friends');
      state.friends = data.friends || [];
    } else {
      state.friends = readBrowserFriends();
    }
    indexDiscoveredFromProfiles(state.friends);
    renderRoster();
  } catch (err) {
    showToast(`Could not load saved friends: ${err.message}`, 'error');
    renderRoster();
  }

  await handleOAuthCallbackIfPresent();
  await ensureLoggedInUserTracked({ force: false, silent: true });
}

init();
