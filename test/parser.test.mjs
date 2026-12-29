import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeUsername, parseUntappdProfileHtml } from '../src/parser.js';
import { FriendsStore } from '../src/store.js';
import { createApp } from '../server.js';
import {
  commentUntappdCheckin,
  exchangeProxyTokenCode,
  fetchAuthenticatedUserFriendsPage,
  fetchUntappdProfileWithToken,
  generateUsernameCandidates,
  searchUntappdProfilesByWeb,
  toastUntappdCheckin,
} from '../src/untappdClient.js';
import healthHandler from '../api/health.js';
import lookupHandler from '../api/lookup.js';
import searchHandler from '../api/search.js';
import authExchangeHandler from '../api/auth-exchange.js';
import myFriendsHandler from '../api/my-friends.js';
import toastHandler from '../api/toast.js';
import commentHandler from '../api/comment.js';

const SAMPLE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Greg Avola on Untappd</title>
  <meta property="og:url" content="https://untappd.com/user/gregavola" />
  <meta property="og:title" content="Greg Avola" />
</head>
<body>
  <div class="profile_header" data-image-url="https://assets.untappd.com/coverphoto/sample.jpg">
    <div class="user-info">
      <div class="user-avatar has-flair">
        <div class="avatar-holder has-flair">
          <img src="https://gravatar.com/avatar/abc123?size=125" alt="User avatar">
          <img class="user-flair-overlay" src="https://assets.untappd.com/assets/images/flairs/Moderator.png" alt="">
        </div>
      </div>
      <div class="info">
        <h1>Greg Avola</h1>
        <div class="user-details">
          <p class="username">gregavola</p>
          <p class="location">Connecticut</p>
        </div>
        <div class="stats">
          <a href="/user/gregavola"><span class="stat">3,790</span><span class="title">Total</span></a>
          <a href="/user/gregavola/beers"><span class="stat">2,400</span><span class="title">Unique</span></a>
          <a href="/user/gregavola/badges"><span class="stat">1,739</span><span class="title">Badges</span></a>
          <a href="/user/gregavola/friends"><span class="stat">7,581</span><span class="title">Friends</span></a>
        </div>
      </div>
    </div>
  </div>
  <div id="main-stream">
    <div class="item" id="checkin_988496714" data-checkin-id="988496714">
      <div class="checkin">
        <div class="top">
          <a href="/b/alvarium-tepache-sour/4138042" class="label">
            <img src="https://assets.untappd.com/site/beer_logos/beer-4138042_sm.jpeg" alt="Beer">
          </a>
          <p class="text">
            <a href="/user/gregavola" class="user">Greg Avola</a> is drinking an
            <a href="/b/alvarium-tepache-sour/4138042">Tepache Sour</a> by
            <a href="/AlvariumBeer">Alvarium Beer Company</a> at
            <a href="/v/at-home/9917985">Untappd at Home</a>
          </p>
          <div class="rating-serving">
            <p class="serving"><span>Can</span></p>
            <div class="caps" data-rating="4.25"></div>
          </div>
          <div class="tagged-friends">
            <strong>Tagged Friends</strong>
            <div>
              <div class="avatar"><a href="/user/iamfoley"><img src="https://assets.untappd.com/profile/a.jpg" alt="Ashley avatar"></a></div>
            </div>
          </div>
        </div>
        <div class="bottom">
          <a href="/user/gregavola/checkin/988496714" class="time timezoner">Wed, 20 Jan 2021 23:48:00 +0000</a>
        </div>
        <div class="cheers">
          <span class="toast-list">
            <a class="user-toasts" data-user-name="CPops" href="/user/CPops" title="Chris Poeppelmeier">
              <img src="https://assets.untappd.com/profile/b.jpg" alt="Chris">
            </a>
          </span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

test('normalizeUsername handles handles, URLs, and invalid input', () => {
  assert.equal(normalizeUsername('gregavola'), 'gregavola');
  assert.equal(normalizeUsername('@gregavola'), 'gregavola');
  assert.equal(normalizeUsername('https://untappd.com/user/gregavola'), 'gregavola');
  assert.equal(normalizeUsername('http://www.untappd.com/user/Beer_Fan.99/beers?sort=highest'), 'Beer_Fan.99');
  assert.equal(normalizeUsername('untappd.com/user/timm/'), 'timm');
  assert.equal(normalizeUsername(''), '');
  assert.equal(normalizeUsername('not a valid user!'), '');
});

test('parseUntappdProfileHtml extracts stats, avatar, latest checkin, and discovered friends', () => {
  const profile = parseUntappdProfileHtml(SAMPLE_HTML, 'gregavola');
  assert.equal(profile.username, 'gregavola');
  assert.equal(profile.displayName, 'Greg Avola');
  assert.equal(profile.location, 'Connecticut');
  assert.equal(profile.avatar, 'https://gravatar.com/avatar/abc123?size=125');
  assert.equal(profile.flair, 'https://assets.untappd.com/assets/images/flairs/Moderator.png');
  assert.equal(profile.coverPhoto, 'https://assets.untappd.com/coverphoto/sample.jpg');
  assert.equal(profile.isPrivate, false);
  assert.deepEqual(profile.stats, {
    total: 3790,
    unique: 2400,
    badges: 1739,
    friends: 7581,
  });
  assert.equal(profile.latestCheckin.beerName, 'Tepache Sour');
  assert.equal(profile.latestCheckin.breweryName, 'Alvarium Beer Company');
  assert.equal(profile.latestCheckin.venueName, 'Untappd at Home');
  assert.equal(profile.latestCheckin.rating, 4.25);
  assert.equal(profile.latestCheckin.servingStyle, 'Can');
  assert.equal(profile.discoveredFriends.length, 2);
  assert.deepEqual(
    profile.discoveredFriends.map((d) => d.username).sort(),
    ['CPops', 'iamfoley']
  );
});

test('parseUntappdProfileHtml throws NOT_FOUND on 404 page', () => {
  assert.throws(
    () => parseUntappdProfileHtml('<html><head><title>Page Not Found | Untappd</title></head></html>', 'nope'),
    (err) => err.code === 'NOT_FOUND'
  );
});

test('FriendsStore persists profiles and computes check-in deltas', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'untappd-store-'));
  const store = new FriendsStore(path.join(tmpDir, 'friends.json'));

  const initial = parseUntappdProfileHtml(SAMPLE_HTML, 'gregavola');
  const saved1 = store.upsert(initial);
  assert.equal(saved1.stats.total, 3790);
  assert.equal(saved1.lastDelta.total, 0);

  const updated = {
    ...initial,
    stats: { ...initial.stats, total: 3794, unique: 2402 },
  };
  const saved2 = store.upsert(updated);
  assert.equal(saved2.stats.total, 3794);
  assert.equal(saved2.lastDelta.total, 4);
  assert.equal(saved2.lastDelta.unique, 2);
  assert.equal(saved2.history.length, 2);

  assert.equal(store.remove('GREGAVOLA'), true);
  assert.equal(store.readAll().length, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('HTTP server API supports lookup, add, refresh, list, and delete', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'untappd-api-'));
  let checkins = 3790;
  const mockFetch = async (url) => {
    if (String(url).includes('/user/missing_user')) {
      return new Response('<html><title>Page Not Found | Untappd</title></html>', { status: 404 });
    }
    const html = SAMPLE_HTML.replace('3,790', checkins.toLocaleString());
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
  };

  const server = createApp({ dataFile: path.join(tmpDir, 'friends.json'), fetchImpl: mockFetch });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Lookup preview
    const lookupRes = await fetch(`${base}/api/lookup?q=https://untappd.com/user/gregavola`);
    assert.equal(lookupRes.status, 200);
    const lookupJson = await lookupRes.json();
    assert.equal(lookupJson.profile.username, 'gregavola');
    assert.equal(lookupJson.alreadyTracked, false);

    // 2. 404 lookup
    const missingRes = await fetch(`${base}/api/lookup?q=missing_user`);
    assert.equal(missingRes.status, 404);

    // 3. Add friend
    const addRes = await fetch(`${base}/api/friends`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'gregavola' }),
    });
    assert.equal(addRes.status, 201);
    const addJson = await addRes.json();
    assert.equal(addJson.friends.length, 1);
    assert.equal(addJson.friends[0].stats.total, 3790);

    // 4. Refresh friend after check-in count increments
    checkins = 3793;
    const refRes = await fetch(`${base}/api/friends/gregavola/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(refRes.status, 200);
    const refJson = await refRes.json();
    assert.equal(refJson.friend.stats.total, 3793);
    assert.equal(refJson.friend.lastDelta.total, 3);

    // 5. Delete friend
    const delRes = await fetch(`${base}/api/friends/gregavola`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.friends.length, 0);

    // 6. Serve index.html
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const body = await htmlRes.text();
    assert.ok(body.includes('UNTAPPD'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Vercel serverless handlers work for health and invalid lookup validation', async () => {
  const makeRes = () => {
    const out = { statusCode: 200, headers: {}, body: null };
    return {
      out,
      setHeader(k, v) { out.headers[k] = v; },
      status(code) { out.statusCode = code; return this; },
      json(data) { out.body = data; return this; },
    };
  };

  const healthRes = makeRes();
  healthHandler({ method: 'GET' }, healthRes);
  assert.equal(healthRes.out.statusCode, 200);
  assert.deepEqual(healthRes.out.body, { ok: true, mode: 'serverless' });

  const badLookupRes = makeRes();
  await lookupHandler({ method: 'GET', query: { q: 'not valid!' } }, badLookupRes);
  assert.equal(badLookupRes.out.statusCode, 400);
  assert.equal(badLookupRes.out.body.code, 'INVALID_USERNAME');

  const badMethodRes = makeRes();
  await lookupHandler({ method: 'DELETE', query: {} }, badMethodRes);
  assert.equal(badMethodRes.out.statusCode, 405);

  const emptySearchRes = makeRes();
  await searchHandler({ method: 'GET', query: { q: '' } }, emptySearchRes);
  assert.equal(emptySearchRes.out.statusCode, 400);
});

test('generateUsernameCandidates creates realistic handle variants', () => {
  const variants = generateUsernameCandidates('Greg Avola');
  assert.deepEqual(variants, ['gregavola', 'greg_avola', 'greg.avola', 'greg-avola', 'gavola', 'greg_a']);
  assert.deepEqual(generateUsernameCandidates('https://untappd.com/user/timm/beers'), ['timm']);
  assert.deepEqual(generateUsernameCandidates('beer_fan'), ['beer_fan', 'beerfan']);
});

test('searchUntappdProfilesByWeb returns multiple matching profiles across variants', async () => {
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/user/gregavola')) {
      return new Response(SAMPLE_HTML, { status: 200 });
    }
    if (u.endsWith('/user/greg_avola')) {
      const altHtml = SAMPLE_HTML
        .replace(/<p class="username">gregavola<\/p>/, '<p class="username">greg_avola</p>')
        .replace(/<h1>Greg Avola<\/h1>/, '<h1>Greg Avola Alt</h1>');
      return new Response(altHtml, { status: 200 });
    }
    return new Response('<html><title>Page Not Found | Untappd</title></html>', { status: 404 });
  };

  const payload = await searchUntappdProfilesByWeb('Greg Avola', { fetchImpl: mockFetch });
  assert.equal(payload.results.length, 2);
  assert.deepEqual(
    payload.results.map((r) => r.username),
    ['gregavola', 'greg_avola']
  );
  assert.equal(payload.results[0].matchType, 'exact');
  assert.equal(payload.results[1].matchType, 'variant');
});

test('OAuth proxy exchange, friends page, and private profile token helpers work', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    const u = String(url);
    calls.push({ u, method: init?.method || 'GET' });
    if (u === 'https://utpd-oauth.craftbeers.app/get-token') {
      return new Response(JSON.stringify({ access_token: 'tok_123' }), { status: 200 });
    }
    if (u.startsWith('https://api.untappd.com/v4/user/friends?')) {
      return new Response(
        JSON.stringify({
          response: {
            total_count: 1,
            items: [
              {
                user: {
                  user_name: 'beerbuddy',
                  first_name: 'Beer',
                  last_name: 'Buddy',
                  user_avatar: 'https://assets.untappd.com/profile/bb.jpg',
                  location: 'Sydney',
                },
              },
            ],
          },
        }),
        { status: 200, headers: { 'x-ratelimit-remaining': '98' } }
      );
    }
    if (u.startsWith('https://api.untappd.com/v4/user/info/privatepal?')) {
      return new Response(
        JSON.stringify({
          response: {
            user: {
              user_name: 'privatepal',
              first_name: 'Private',
              last_name: 'Pal',
              is_private: true,
              user_avatar: 'https://assets.untappd.com/profile/pp.jpg',
              stats: { total_checkins: 420, total_beers: 310, total_badges: 95, total_friends: 40 },
              checkins: {
                items: [
                  {
                    checkin_id: 999111,
                    created_at: 'Tue, 29 Dec 2026 08:00:00 +0000',
                    rating_score: 4.5,
                    serving_type: 'Draft',
                    beer: { beer_name: 'Hazy Pale', beer_label: 'https://assets.untappd.com/beer.jpg' },
                    brewery: { brewery_name: 'Local Brew Co' },
                    venue: { venue_name: 'Corner Tap' },
                  },
                ],
              },
            },
          },
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const exchanged = await exchangeProxyTokenCode('code_xyz', 'shoeys', mockFetch);
  assert.equal(exchanged.accessToken, 'tok_123');
  assert.equal(exchanged.provider, 'shoeys');

  const friendsPage = await fetchAuthenticatedUserFriendsPage('tok_123', { offset: 0, limit: 50 }, mockFetch);
  assert.equal(friendsPage.friends.length, 1);
  assert.equal(friendsPage.friends[0].username, 'beerbuddy');
  assert.equal(friendsPage.rateLimitRemaining, 98);
  assert.equal(friendsPage.hasMore, false);

  const privProfile = await fetchUntappdProfileWithToken('privatepal', 'tok_123', mockFetch);
  assert.equal(privProfile.stats.unique, 310);
  assert.equal(privProfile.stats.total, 420);
  assert.equal(privProfile.latestCheckin.beerName, 'Hazy Pale');
  assert.equal(privProfile.latestCheckin.rating, 4.5);

  // Serverless handler validation checks
  const makeRes = () => {
    const out = { statusCode: 200, headers: {}, body: null };
    return {
      out,
      setHeader(k, v) { out.headers[k] = v; },
      status(code) { out.statusCode = code; return this; },
      json(data) { out.body = data; return this; },
    };
  };

  const badAuthRes = makeRes();
  await authExchangeHandler({ method: 'POST', body: {} }, badAuthRes);
  assert.equal(badAuthRes.out.statusCode, 400);

  const badFriendsRes = makeRes();
  await myFriendsHandler({ method: 'POST', headers: {}, body: {} }, badFriendsRes);
  assert.equal(badFriendsRes.out.statusCode, 401);

  // Toast helper & handler tests
  const toastMockFetch = async (url, init) => {
    assert.equal(init.method, 'POST');
    assert.ok(String(url).includes('/v4/checkin/toast/988496714?access_token=tok_123'));
    return new Response(
      JSON.stringify({
        meta: { code: 200 },
        response: { like_type: 'toast', toasts: { total_count: 14, auth_toast: true } },
      }),
      { status: 200 }
    );
  };
  const toastResult = await toastUntappdCheckin('988496714', 'tok_123', toastMockFetch);
  assert.equal(toastResult.ok, true);
  assert.equal(toastResult.toasted, true);
  assert.equal(toastResult.toastCount, 14);

  const badToastRes = makeRes();
  await toastHandler({ method: 'POST', headers: {}, body: { checkin_id: '123' } }, badToastRes);
  assert.equal(badToastRes.out.statusCode, 401);

  // Comment helper & handler tests (happy path + 404 fallback + validation)
  const commentMockFetch = async (url, init) => {
    assert.equal(init.method, 'POST');
    assert.ok(String(url).includes('/v4/checkin/addcomment/988496714?access_token=tok_123'));
    assert.equal(init.body, 'comment=Looks+delicious%21');
    return new Response(
      JSON.stringify({
        meta: { code: 200 },
        response: { comments: { total_count: 3 } },
      }),
      { status: 200 }
    );
  };
  const commentResult = await commentUntappdCheckin('988496714', 'Looks delicious!', 'tok_123', commentMockFetch);
  assert.equal(commentResult.ok, true);
  assert.equal(commentResult.checkinId, '988496714');
  assert.equal(commentResult.commentCount, 3);

  const fallbackCalls = [];
  const commentFallbackFetch = async (url) => {
    fallbackCalls.push(String(url));
    if (String(url).includes('/addcomment/')) {
      return new Response('{}', { status: 404 });
    }
    return new Response(
      JSON.stringify({ meta: { code: 200 }, response: { comments: { count: 1 } } }),
      { status: 200 }
    );
  };
  const fallbackResult = await commentUntappdCheckin('988496714', 'Nice pour', 'tok_123', commentFallbackFetch);
  assert.equal(fallbackResult.ok, true);
  assert.equal(fallbackCalls.length, 2);
  assert.ok(fallbackCalls[1].includes('/v4/checkin/add_comment/988496714'));

  await assert.rejects(
    () => commentUntappdCheckin('988496714', '   ', 'tok_123', commentMockFetch),
    (err) => err.code === 'INVALID_COMMENT'
  );
  await assert.rejects(
    () => commentUntappdCheckin('988496714', 'a'.repeat(141), 'tok_123', commentMockFetch),
    (err) => err.code === 'INVALID_COMMENT'
  );

  const unauthCommentRes = makeRes();
  await commentHandler({ method: 'POST', headers: {}, body: { checkin_id: '123', comment: 'Hi' } }, unauthCommentRes);
  assert.equal(unauthCommentRes.out.statusCode, 401);

  const emptyCommentRes = makeRes();
  await commentHandler(
    { method: 'POST', headers: { 'x-untappd-token': 'tok_123' }, body: { checkin_id: '123', comment: '' } },
    emptyCommentRes
  );
  assert.equal(emptyCommentRes.out.statusCode, 400);
});

