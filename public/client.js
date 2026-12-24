/**
 * Untappd Friends Tracker — Interactive Frontend
 * Supports both Vercel Serverless mode (localStorage persistence + /api/lookup + /api/search)
 * and local Node server mode (/api/friends JSON persistence).
 */

const STORAGE_KEY = 'untappd_friends_tracker_v1';
const DIRECTORY_KEY = 'untappd_buddy_directory_v1';

const state = {
  mode: 'serverless', // 'local' | 'serverless' (detected via /api/health)
  friends: [],
  buddyDirectory: new Map(), // lowercase username -> { username, displayName, avatar, sourceFrom }
  searchResults: [],
  searchQuery: '',
  searchLoading: false,
  selectedFriendUsername: null,
  sortBy: 'total',
  filterText: '',
  compact: false,
  autoScroll: false,
  autoScrollHoverPaused: false,
  autoRefreshMs: 0,
  autoRefreshTimer: null,
  lastSyncedAt: null,
};

// DOM references
const el = {
  openSearchModalBtn: document.getElementById('openSearchModalBtn'),
  closeSearchModalBtn: document.getElementById('closeSearchModalBtn'),
  searchModal: document.getElementById('searchModal'),
  tabWebSearch: document.getElementById('tabWebSearch'),
  tabApiImport: document.getElementById('tabApiImport'),
  panelWebSearch: document.getElementById('panelWebSearch'),
  panelApiImport: document.getElementById('panelApiImport'),
  searchForm: document.getElementById('searchForm'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  lookupBtn: document.getElementById('lookupBtn'),
  quickAddBtn: document.getElementById('quickAddBtn'),
  lookupPreview: document.getElementById('lookupPreview'),
  kpiFriends: document.getElementById('kpiFriends'),
  kpiTotalCheckins: document.getElementById('kpiTotalCheckins'),
  kpiTotalUnique: document.getElementById('kpiTotalUnique'),
  kpiAvgUnique: document.getElementById('kpiAvgUnique'),
  kpiLeader: document.getElementById('kpiLeader'),
  rosterCountPill: document.getElementById('rosterCountPill'),
  lastSyncedLabel: document.getElementById('lastSyncedLabel'),
  filterInput: document.getElementById('filterInput'),
  sortPills: document.querySelectorAll('.sort-pill'),
  autoScrollBtn: document.getElementById('autoScrollBtn'),
  compactToggleBtn: document.getElementById('compactToggleBtn'),
  friendsScrollWindow: document.getElementById('friendsScrollWindow'),
  refreshAllBtn: document.getElementById('refreshAllBtn'),
  autoRefreshSelect: document.getElementById('autoRefreshSelect'),
  apiImportForm: document.getElementById('apiImportForm'),
  apiUsername: document.getElementById('apiUsername'),
  apiClientId: document.getElementById('apiClientId'),
  apiClientSecret: document.getElementById('apiClientSecret'),
  fetchApiFriendsBtn: document.getElementById('fetchApiFriendsBtn'),
  apiCandidatesWrap: document.getElementById('apiCandidatesWrap'),
  friendActionModal: document.getElementById('friendActionModal'),
  closeFriendActionBtn: document.getElementById('closeFriendActionBtn'),
  friendActionHeader: document.getElementById('friendActionHeader'),
  friendActionStats: document.getElementById('friendActionStats'),
  modalRefreshFriendBtn: document.getElementById('modalRefreshFriendBtn'),
  modalOpenUntappdBtn: document.getElementById('modalOpenUntappdBtn'),
  modalDeleteFriendBtn: document.getElementById('modalDeleteFriendBtn'),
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
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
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
  const matches = [];

  for (const buddy of state.buddyDirectory.values()) {
    const hay = `${buddy.username} ${buddy.displayName || ''}`.toLowerCase();
    const ok = tokens.every((t) => hay.includes(t));
    if (!ok) continue;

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
      alreadyTracked: trackedSet.has(buddy.username.toLowerCase()),
    });
  }

  // Prefer prefix matches first, then alphabetical
  matches.sort((a, b) => {
    const aStarts =
      a.username.toLowerCase().startsWith(needle) ||
      a.displayName.toLowerCase().startsWith(needle);
    const bStarts =
      b.username.toLowerCase().startsWith(needle) ||
      b.displayName.toLowerCase().startsWith(needle);
    if (aStarts !== bStarts) return aStarts ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  });

  return matches.slice(0, 25);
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

function openSearchModal(tab = 'web') {
  setModalTab(tab);
  el.searchModal.classList.remove('hidden');
  setTimeout(() => {
    if (tab === 'web') el.searchInput.focus();
    else el.apiUsername.focus();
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

  el.friendActionStats.innerHTML = `
    <div class="stat-box ${state.sortBy === 'total' ? 'stat-box-active' : ''}">
      <span class="stat-num">${fmtNum(friend.stats?.total)}</span>
      <span class="stat-lbl">Total</span>
    </div>
    <div class="stat-box ${state.sortBy === 'unique' ? 'stat-box-active' : ''}">
      <span class="stat-num">${fmtNum(friend.stats?.unique)}</span>
      <span class="stat-lbl">Unique</span>
    </div>
    <div class="stat-box ${state.sortBy === 'badges' ? 'stat-box-active' : ''}">
      <span class="stat-num">${fmtNum(friend.stats?.badges)}</span>
      <span class="stat-lbl">Badges</span>
    </div>
    <div class="stat-box">
      <span class="stat-num">${fmtNum(friend.stats?.friends)}</span>
      <span class="stat-lbl">Friends</span>
    </div>
  `;

  el.modalOpenUntappdBtn.href = profileUrl;
}

function openFriendActionModal(username) {
  const friend = state.friends.find((f) => f.username.toLowerCase() === String(username || '').toLowerCase());
  if (!friend) return;
  state.selectedFriendUsername = friend.username;
  renderFriendActionModal(friend);
  el.friendActionModal.classList.remove('hidden');
}

function closeFriendActionModal() {
  state.selectedFriendUsername = null;
  el.friendActionModal.classList.add('hidden');
}

function setModalTab(tab) {
  const isWeb = tab === 'web';
  el.tabWebSearch.classList.toggle('active', isWeb);
  el.tabWebSearch.setAttribute('aria-selected', String(isWeb));
  el.tabApiImport.classList.toggle('active', !isWeb);
  el.tabApiImport.setAttribute('aria-selected', String(!isWeb));
  el.panelWebSearch.classList.toggle('hidden', !isWeb);
  el.panelApiImport.classList.toggle('hidden', isWeb);
}

/* ==========================================================================
   Rendering: Summary KPIs & Scrolling Roster Window
   ========================================================================== */

function computeRankedFriends() {
  const sorted = [...state.friends].sort((a, b) => {
    if (state.sortBy === 'unique') return (b.stats?.unique || 0) - (a.stats?.unique || 0);
    if (state.sortBy === 'badges') return (b.stats?.badges || 0) - (a.stats?.badges || 0);
    if (state.sortBy === 'name') {
      return (a.displayName || a.username).localeCompare(b.displayName || b.username);
    }
    return (b.stats?.total || 0) - (a.stats?.total || 0);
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

function renderSummary() {
  const friends = state.friends;
  const totalCheckins = friends.reduce((sum, f) => sum + (f.stats?.total || 0), 0);
  const totalUnique = friends.reduce((sum, f) => sum + (f.stats?.unique || 0), 0);
  const avgUnique = friends.length ? Math.round(totalUnique / friends.length) : 0;

  el.kpiFriends.textContent = fmtNum(friends.length);
  el.kpiTotalCheckins.textContent = fmtNum(totalCheckins);
  el.kpiTotalUnique.textContent = fmtNum(totalUnique);
  el.kpiAvgUnique.textContent = `${fmtNum(avgUnique)} avg per friend`;
  el.rosterCountPill.textContent = fmtNum(friends.length);

  if (friends.length === 0) {
    el.kpiLeader.innerHTML = '<span class="leader-placeholder">Add friends to crown #1</span>';
    return;
  }

  const leader = [...friends].sort((a, b) => (b.stats?.total || 0) - (a.stats?.total || 0))[0];
  const avatarHtml = leader.avatar
    ? `<img src="${escapeHtml(leader.avatar)}" alt="${escapeHtml(leader.displayName)}" />`
    : `<div class="avatar-fallback" style="width:34px;height:34px;font-size:0.75rem">${escapeHtml(getInitials(leader.displayName, leader.username))}</div>`;

  el.kpiLeader.innerHTML = `
    ${avatarHtml}
    <div class="leader-mini-info">
      <div class="leader-mini-name">${escapeHtml(leader.displayName || leader.username)}</div>
      <div class="leader-mini-count mono">${fmtNum(leader.stats?.total)} check-ins</div>
    </div>
  `;
}

function renderFriendCard(friend, rank) {
  const total = friend.stats?.total || 0;
  const unique = friend.stats?.unique || 0;
  const badges = friend.stats?.badges || 0;
  const friendCount = friend.stats?.friends || 0;
  const uniquePct = total > 0 ? Math.min(100, Math.round((unique / total) * 100)) : 0;
  const deltaTotal = friend.lastDelta?.total || 0;

  const medalClass = rank === 1 ? 'medal-1' : rank === 2 ? 'medal-2' : rank === 3 ? 'medal-3' : '';
  const initials = getInitials(friend.displayName, friend.username);
  const profileUrl = friend.profileUrl || `https://untappd.com/user/${encodeURIComponent(friend.username)}`;

  const latest = friend.latestCheckin;
  const latestHtml = latest && latest.beerName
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

  return `
    <article class="friend-card ${rank === 1 ? 'rank-1' : ''}" data-username="${escapeHtml(friend.username)}" tabindex="0" role="button" aria-label="Options for ${escapeHtml(friend.displayName || friend.username)}">
      ${friend.coverPhoto ? `<div class="friend-cover-bg" style="background-image:url('${escapeHtml(friend.coverPhoto)}')"></div>` : ''}
      <div class="friend-card-main">
        <div class="rank-badge ${medalClass}" title="Rank #${rank}">#${rank}</div>

        <div class="friend-identity ${state.sortBy === 'name' ? 'friend-identity-active' : ''}">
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
            <div class="stat-box ${state.sortBy === 'total' ? 'stat-box-active' : ''}">
              ${deltaTotal > 0 ? `<span class="delta-badge" title="New check-ins since previous sync">+${fmtNum(deltaTotal)}</span>` : ''}
              <span class="stat-num">${fmtNum(total)}</span>
              <span class="stat-lbl">Total</span>
            </div>
            <div class="stat-box ${state.sortBy === 'unique' ? 'stat-box-active' : ''}">
              <span class="stat-num">${fmtNum(unique)}</span>
              <span class="stat-lbl">Unique</span>
            </div>
            <div class="stat-box ${state.sortBy === 'badges' ? 'stat-box-active' : ''}">
              <span class="stat-num">${fmtNum(badges)}</span>
              <span class="stat-lbl">Badges</span>
            </div>
            <div class="stat-box">
              <span class="stat-num">${fmtNum(friendCount)}</span>
              <span class="stat-lbl">Friends</span>
            </div>
          </div>
          <div class="ratio-wrap" title="${uniquePct}% of check-ins are unique beers">
            <div class="ratio-track"><div class="ratio-fill" style="width:${uniquePct}%"></div></div>
            <span class="ratio-text mono">${uniquePct}% unique</span>
          </div>
        </div>
      </div>
      ${latestHtml}
    </article>
  `;
}

function renderRoster() {
  renderSummary();
  el.friendsScrollWindow.classList.toggle('compact', state.compact);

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
    document.getElementById('emptyFindFriendsBtn')?.addEventListener('click', () => openSearchModal('web'));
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
      const isLive = r.matchType === 'exact' || r.matchType === 'variant';
      const badgeLabel = r.matchType === 'exact' ? 'Exact' : r.matchType === 'variant' ? 'Live Match' : 'Circle';
      const statsHtml = r.stats
        ? `
          <div class="search-result-stats">
            <span class="mini-stat-pill"><strong>${fmtNum(r.stats.total)}</strong> total</span>
            <span class="mini-stat-pill">${fmtNum(r.stats.unique)} unique</span>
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
                <span class="match-badge ${isLive ? '' : 'circle'}">${badgeLabel}</span>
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

async function refreshSingleFriend(username, btnEl) {
  const svg = btnEl?.querySelector('svg');
  svg?.classList.add('spinning');
  if (btnEl) btnEl.disabled = true;

  try {
    let updatedFriend;
    if (state.mode === 'serverless') {
      const data = await apiJson(`/api/lookup?q=${encodeURIComponent(username)}`);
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
    const delta = updatedFriend?.lastDelta?.total || 0;
    showToast(
      delta > 0
        ? `${updatedFriend.displayName} updated (+${delta} new check-ins!)`
        : `${updatedFriend.displayName} is up to date (${fmtNum(updatedFriend.stats?.total)} total)`,
      'success'
    );
  } catch (err) {
    showToast(`Refresh failed for @${username}: ${err.message}`, 'error');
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
      for (let i = 0; i < list.length; i++) {
        if (i > 0) await sleep(350);
        try {
          const data = await apiJson(`/api/lookup?q=${encodeURIComponent(list[i].username)}`);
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
   Taproom Smooth Auto-Scroll Loop
   ========================================================================== */

let autoScrollRaf = null;
let lastFrameTs = 0;

function stepAutoScroll(ts) {
  if (!state.autoScroll) return;
  if (!lastFrameTs) lastFrameTs = ts;
  const dt = ts - lastFrameTs;
  lastFrameTs = ts;

  const box = el.friendsScrollWindow;
  const maxScroll = box.scrollHeight - box.clientHeight;
  if (!state.autoScrollHoverPaused && maxScroll > 4) {
    box.style.scrollBehavior = 'auto';
    box.scrollTop += (dt * 28) / 1000;
    if (box.scrollTop >= maxScroll - 1) {
      box.scrollTop = 0;
    }
  }
  autoScrollRaf = requestAnimationFrame(stepAutoScroll);
}

function toggleAutoScroll() {
  state.autoScroll = !state.autoScroll;
  el.autoScrollBtn.classList.toggle('active', state.autoScroll);
  if (state.autoScroll) {
    lastFrameTs = 0;
    autoScrollRaf = requestAnimationFrame(stepAutoScroll);
    showToast('Auto-scroll enabled (hover over list to pause)');
  } else {
    if (autoScrollRaf) cancelAnimationFrame(autoScrollRaf);
    el.friendsScrollWindow.style.scrollBehavior = 'smooth';
  }
}

/* ==========================================================================
   Event Wiring & Initialization
   ========================================================================== */

el.openSearchModalBtn.addEventListener('click', () => openSearchModal('web'));
el.closeSearchModalBtn.addEventListener('click', closeSearchModal);
el.searchModal.addEventListener('click', (e) => {
  if (e.target === el.searchModal) closeSearchModal();
});
el.tabWebSearch.addEventListener('click', () => setModalTab('web'));
el.tabApiImport.addEventListener('click', () => setModalTab('api'));

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!el.friendActionModal.classList.contains('hidden')) closeFriendActionModal();
    else if (!el.searchModal.classList.contains('hidden')) closeSearchModal();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearchModal('web');
  }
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

el.compactToggleBtn.addEventListener('click', () => {
  state.compact = !state.compact;
  el.compactToggleBtn.classList.toggle('active', state.compact);
  renderRoster();
});

el.autoScrollBtn.addEventListener('click', toggleAutoScroll);

el.friendsScrollWindow.addEventListener('mouseenter', () => {
  state.autoScrollHoverPaused = true;
});
el.friendsScrollWindow.addEventListener('mouseleave', () => {
  state.autoScrollHoverPaused = false;
});

el.friendsScrollWindow.addEventListener('click', (e) => {
  if (e.target.closest('a')) return;
  const card = e.target.closest('.friend-card[data-username]');
  if (card) {
    openFriendActionModal(card.dataset.username);
  }
});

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

// Optional API Import Form inside Modal
el.apiImportForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  el.fetchApiFriendsBtn.disabled = true;
  el.fetchApiFriendsBtn.textContent = 'Fetching…';
  el.apiCandidatesWrap.classList.add('hidden');

  try {
    const data = await apiJson('/api/import-api-friends', {
      method: 'POST',
      body: JSON.stringify({
        username: el.apiUsername.value.trim(),
        clientId: el.apiClientId.value.trim(),
        clientSecret: el.apiClientSecret.value.trim(),
      }),
    });
    const list = data.candidates || [];
    if (list.length === 0) {
      el.apiCandidatesWrap.innerHTML = '<p class="field-hint">No friends returned for that username.</p>';
    } else {
      el.apiCandidatesWrap.innerHTML = list
        .map(
          (u) => `
          <div class="api-candidate-row">
            <div class="api-candidate-user">
              ${u.avatar ? `<img src="${escapeHtml(u.avatar)}" alt="" />` : ''}
              <div>
                <div style="font-size:0.86rem;font-weight:600">${escapeHtml(u.displayName)}</div>
                <div class="username-link">@${escapeHtml(u.username)}</div>
              </div>
            </div>
            <button class="btn btn-amber-outline" style="padding:5px 10px;font-size:0.78rem" type="button" data-api-add="${escapeHtml(u.username)}">+ Track</button>
          </div>
        `
        )
        .join('');
    }
    el.apiCandidatesWrap.classList.remove('hidden');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    el.fetchApiFriendsBtn.disabled = false;
    el.fetchApiFriendsBtn.textContent = 'Fetch Friends List';
  }
});

el.apiCandidatesWrap.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-api-add]');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Adding…';
  await addFriendsByQuery(btn.dataset.apiAdd, { clearInput: false });
  btn.textContent = 'Tracked';
});

// Boot: detect local vs Vercel serverless mode
async function init() {
  loadBuddyDirectory();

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
}

init();
