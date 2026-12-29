/**
 * Untappd public profile URL normalizer & HTML parser.
 * Parses https://untappd.com/user/<username> pages without needing an API key.
 */

const HTML_ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#039;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&rsquo;': '’',
  '&lsquo;': '‘',
  '&rdquo;': '”',
  '&ldquo;': '“',
  '&mdash;': '—',
  '&ndash;': '–',
};

export function decodeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&(?:amp|lt|gt|quot|#39|#039|apos|nbsp|rsquo|lsquo|rdquo|ldquo|mdash|ndash);/gi, (m) => {
      return HTML_ENTITIES[m.toLowerCase()] ?? m;
    })
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

export function stripTags(html) {
  if (!html) return '';
  return decodeHtml(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts a normalized Untappd username from:
 * - "gregavola"
 * - "@gregavola"
 * - "untappd.com/user/gregavola"
 * - "https://untappd.com/user/gregavola/beers?foo=1"
 */
export function normalizeUsername(input) {
  if (!input || typeof input !== 'string') return '';
  let raw = input.trim();
  if (!raw) return '';

  // Match full or partial Untappd user URL
  const urlMatch = raw.match(/(?:https?:\/\/)?(?:www\.)?untappd\.com\/user\/([A-Za-z0-9._-]+)/i);
  if (urlMatch) {
    return urlMatch[1].trim();
  }

  // Strip leading @ or slashes
  raw = raw.replace(/^@+/, '').replace(/^\/+|\/+$/g, '').trim();

  // Only allow valid Untappd username characters
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(raw)) {
    return '';
  }
  return raw;
}

export function buildProfileUrl(username) {
  return `https://untappd.com/user/${encodeURIComponent(username)}`;
}

function parseIntStat(raw) {
  if (!raw) return 0;
  const cleaned = String(raw).replace(/[^0-9]/g, '');
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Parses an Untappd public profile HTML document into a structured friend profile object.
 */
export function parseUntappdProfileHtml(html, requestedUsername = '') {
  if (!html || typeof html !== 'string') {
    throw new Error('Empty HTML received from Untappd.');
  }

  // Detect 404 / not found page even if returned with unexpected status
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? decodeHtml(titleMatch[1]).trim() : '';
  if (/page not found/i.test(pageTitle)) {
    const err = new Error(`Untappd user "${requestedUsername}" was not found.`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  // Extract canonical username from <p class="username"> or og:url
  const usernameElemMatch = html.match(/<p[^>]*class=["'][^"']*\busername\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
  const ogUrlMatch = html.match(/<meta[^>]*property=["']og:url["'][^>]*content=["']([^"']+)["']/i);
  const usernameFromOg = ogUrlMatch ? normalizeUsername(ogUrlMatch[1]) : '';
  const username =
    (usernameElemMatch ? stripTags(usernameElemMatch[1]) : '') ||
    usernameFromOg ||
    requestedUsername;

  if (!username) {
    const err = new Error('Could not identify an Untappd profile on that page.');
    err.code = 'PARSE_ERROR';
    throw err;
  }

  // Extract display name from <div class="info"> ... <h1>...</h1> or og:title
  const infoBlockMatch = html.match(/<div[^>]*class=["'][^"']*\binfo\b[^"']*["'][^>]*>[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleMatch = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  const displayName =
    (infoBlockMatch ? stripTags(infoBlockMatch[1]) : '') ||
    (ogTitleMatch ? decodeHtml(ogTitleMatch[1]).trim() : '') ||
    pageTitle.replace(/\s+on\s+Untappd$/i, '').trim() ||
    username;

  // Location
  const locationMatch = html.match(/<p[^>]*class=["'][^"']*\blocation\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
  const location = locationMatch ? stripTags(locationMatch[1]) : '';

  // Cover photo
  let coverPhoto = '';
  const coverDataMatch = html.match(/class=["'][^"']*\bprofile_header\b[^"']*["'][^>]*data-image-url=["']([^"']+)["']/i);
  if (coverDataMatch) {
    coverPhoto = decodeHtml(coverDataMatch[1]);
  } else {
    const coverBgMatch = html.match(/class=["'][^"']*\bprofile_header\b[^"']*["'][^>]*style=["'][^"']*url\(['"]?([^'")]+)['"]?\)/i);
    if (coverBgMatch) coverPhoto = decodeHtml(coverBgMatch[1]);
  }

  // Avatar & optional flair overlay
  let avatar = '';
  let flair = '';
  const userAvatarSection = html.match(/<div[^>]*class=["'][^"']*\buser-avatar\b[^"']*["'][^>]*>([\s\S]*?)<div[^>]*class=["'][^"']*\binfo\b/i);
  if (userAvatarSection) {
    const imgs = [...userAvatarSection[1].matchAll(/<img\b[^>]*>/gi)];
    for (const imgTag of imgs) {
      const tag = imgTag[0];
      const srcMatch = tag.match(/\bsrc=["']([^"']+)["']/i);
      if (!srcMatch) continue;
      const src = decodeHtml(srcMatch[1]);
      if (/user-flair-overlay/i.test(tag)) {
        flair = src;
      } else if (!avatar) {
        avatar = src;
      }
    }
  }
  if (!avatar) {
    const fallbackAvatar = html.match(/<div[^>]*class=["'][^"']*\bavatar-holder\b[^"']*["'][^>]*>[\s\S]*?<img[^>]*src=["']([^"']+)["']/i);
    if (fallbackAvatar) avatar = decodeHtml(fallbackAvatar[1]);
  }

  // Stats block: <div class="stats"> ... <span class="stat">3,790</span> <span class="title">Total</span>
  const stats = {
    total: 0,
    unique: 0,
    badges: 0,
    friends: 0,
  };
  let foundStats = false;
  const statsBlockMatch = html.match(/<div[^>]*class=["'][^"']*\b(?:stats|user-stats)\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (statsBlockMatch) {
    const statPairs = [
      ...statsBlockMatch[1].matchAll(
        /<span[^>]*class=["'][^"']*\b(?:stat|count)\b[^"']*["'][^>]*>([\s\S]*?)<\/span>\s*<span[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi
      ),
    ];
    for (const [, rawCount, rawLabel] of statPairs) {
      const label = stripTags(rawLabel).toLowerCase();
      const val = parseIntStat(stripTags(rawCount));
      if (label.includes('total') || label.includes('check')) {
        stats.total = val;
        foundStats = true;
      } else if (label.includes('unique') || label.includes('beer')) {
        stats.unique = val;
        foundStats = true;
      } else if (label.includes('badge')) {
        stats.badges = val;
        foundStats = true;
      } else if (label.includes('friend')) {
        stats.friends = val;
        foundStats = true;
      }
    }
  }

  // Detect private account
  const isPrivate =
    /this account is private|private account|must be friends with/i.test(html) && !foundStats;

  // Recent check-ins (up to 5) from #main-stream
  const recentCheckins = [];
  const streamIdx = html.indexOf('id="main-stream"');
  if (streamIdx !== -1) {
    const streamSlice = html.slice(streamIdx, streamIdx + 65000);
    const itemStarts = [
      ...streamSlice.matchAll(/<div[^>]*class=["'][^"']*\bitem\b[^"']*["'][^>]*data-checkin-id=["'](\d+)["'][^>]*>/gi),
    ];

    for (let i = 0; i < itemStarts.length && recentCheckins.length < 5; i++) {
      const match = itemStarts[i];
      const checkinId = match[1];
      const startPos = match.index + match[0].length;
      const endPos = i + 1 < itemStarts.length ? itemStarts[i + 1].index : streamSlice.length;
      const itemHtml = streamSlice.slice(startPos, endPos);

      const labelImgMatch = itemHtml.match(/<a[^>]*class=["'][^"']*\blabel\b[^"']*["'][^>]*>[\s\S]*?<img[^>]*src=["']([^"']+)["']/i);
      const textMatch = itemHtml.match(/<p[^>]*class=["'][^"']*\btext\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
      const ratingMatch = itemHtml.match(/data-rating=["']([0-9.]+)["']/i);
      const servingMatch = itemHtml.match(/<p[^>]*class=["'][^"']*\bserving\b[^"']*["'][^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);
      const timeMatch = itemHtml.match(/<a[^>]*class=["'][^"']*\btime\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
      const cheersCountMatch = itemHtml.match(/<div[^>]*class=["'][^"']*\bcheers\b[^"']*["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*\bcount\b[^"']*["'][^>]*>[\s\S]*?<span[^>]*>([\d,]+)<\/span>/i);

      let beerName = '';
      let beerUrl = '';
      let breweryName = '';
      let venueName = '';
      let summaryText = '';

      if (textMatch) {
        const pHtml = textMatch[1];
        summaryText = stripTags(pHtml);
        const beerAnchor = pHtml.match(/<a[^>]*href=["'](\/b\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (beerAnchor) {
          beerUrl = `https://untappd.com${decodeHtml(beerAnchor[1])}`;
          beerName = stripTags(beerAnchor[2]);
        }
        const byAnchor = pHtml.match(/\bby\s+<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (byAnchor) {
          breweryName = stripTags(byAnchor[2]);
        }
        const atAnchor = pHtml.match(/\bat\s+<a[^>]*href=["'](\/v\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (atAnchor) {
          venueName = stripTags(atAnchor[2]);
        }
      }

      if (!beerName) continue;

      recentCheckins.push({
        id: checkinId,
        url: `https://untappd.com/user/${encodeURIComponent(username)}/checkin/${checkinId}`,
        beerName,
        beerUrl,
        breweryName,
        venueName,
        beerLabel: labelImgMatch ? decodeHtml(labelImgMatch[1]) : '',
        rating: ratingMatch ? parseFloat(ratingMatch[1]) : null,
        servingStyle: servingMatch ? stripTags(servingMatch[1]) : '',
        createdAt: timeMatch ? stripTags(timeMatch[1]) : '',
        toastCount: cheersCountMatch ? parseIntStat(cheersCountMatch[1]) : 0,
        toastedByMe: false,
        summary: summaryText,
      });
    }
  }
  const latestCheckin = recentCheckins[0] || null;

  // Discover friends from tagged friends and toasters on the profile page
  const discoveredMap = new Map();
  const selfLower = username.toLowerCase();

  // Pattern 1: Toast avatars (<a class="user-toasts..." data-user-name="CPops" href="/user/CPops" title="Chris ..."><img src="...">)
  const toastMatches = [
    ...html.matchAll(
      /<a[^>]*class=["'][^"']*\buser-toasts\b[^"']*["'][^>]*data-user-name=["']([^"']+)["'][^>]*title=["']([^"']*)["'][^>]*>[\s\S]*?<img[^>]*src=["']([^"']+)["']/gi
    ),
  ];
  for (const [, uName, fullName, imgSrc] of toastMatches) {
    const cleanU = normalizeUsername(uName);
    if (!cleanU || cleanU.toLowerCase() === selfLower) continue;
    if (!discoveredMap.has(cleanU.toLowerCase())) {
      discoveredMap.set(cleanU.toLowerCase(), {
        username: cleanU,
        displayName: decodeHtml(fullName).trim() || cleanU,
        avatar: decodeHtml(imgSrc),
        source: 'toasted',
      });
    }
  }

  // Pattern 2: Tagged friends (<div class="tagged-friends"> ... <a href="/user/iamfoley"><img src="..." alt="Ashley avatar">)
  const taggedBlocks = [...html.matchAll(/<div[^>]*class=["'][^"']*\btagged-friends\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi)];
  for (const [, block] of taggedBlocks) {
    const friendLinks = [...block.matchAll(/<a[^>]*href=["']\/user\/([A-Za-z0-9._-]+)["'][^>]*>[\s\S]*?<img[^>]*src=["']([^"']+)["'][^>]*alt=["']([^"']*)["']/gi)];
    for (const [, uName, imgSrc, altText] of friendLinks) {
      const cleanU = normalizeUsername(uName);
      if (!cleanU || cleanU.toLowerCase() === selfLower) continue;
      const cleanName = decodeHtml(altText).replace(/\s*avatar$/i, '').trim() || cleanU;
      if (!discoveredMap.has(cleanU.toLowerCase())) {
        discoveredMap.set(cleanU.toLowerCase(), {
          username: cleanU,
          displayName: cleanName,
          avatar: decodeHtml(imgSrc),
          source: 'tagged',
        });
      }
    }
  }

  return {
    username,
    displayName,
    profileUrl: buildProfileUrl(username),
    location,
    avatar,
    flair,
    coverPhoto,
    isPrivate,
    stats,
    latestCheckin,
    recentCheckins,
    discoveredFriends: [...discoveredMap.values()].slice(0, 24),
    fetchedAt: new Date().toISOString(),
  };
}
