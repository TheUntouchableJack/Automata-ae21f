// Firebase Cloud Messaging — must be first in service worker
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

firebase.initializeApp({
    apiKey: "AIzaSyCtCO-WrPRsNhHA_YHrlZB5yUhH41FRwwo",
    projectId: "royalty-rewards-23f4f",
    messagingSenderId: "238839427409",
    appId: "1:238839427409:web:a69d43d4a404f814872370"
});

const fcmMessaging = firebase.messaging();

// Handle background push notifications (app not in foreground)
fcmMessaging.onBackgroundMessage((payload) => {
    console.log('[SW] Background message:', payload);
    if (payload.data && !payload.notification) {
        const title = payload.data.title || 'Royalty Rewards';
        const options = {
            body: payload.data.body || '',
            icon: '/icons/icon-192.png',
            badge: '/icons/badge-72.png',
            tag: payload.data.tag || 'royalty-notification',
            data: { url: payload.data.url || '/customer-app/app.html' }
        };
        self.registration.showNotification(title, options);
    }
});

/**
 * Royalty Customer App Service Worker
 * Provides offline support and caching for the PWA
 */

// ⚠️ Bump this generation on every client release. The fetch handler serves
// cache-first keyed on the FULL URL, so a returning PWA user keeps the old
// social.js/social.css until the cache name changes and the old caches are
// evicted — a ?v= bump in the HTML alone is not enough once the HTML itself is
// cached.
// v26 (2026-11-30, birthdays): Edit Profile has an optional Birthday (month + day) saved with
// member_set_birthday. A cached v25 app.html has no field, so no returning member could add one.
//
// v25 (2026-11-22, member sign-in): loyalty members sign in with an emailed code and
// a real Supabase session (storageKey royalty-member-auth). index.html lost its PIN
// forms and app.html calls check_in / member_* RPCs keyed on auth.uid(). A cached
// v24 app.html would still look for app_member_id in localStorage and bounce every
// signed-in member back to the join page. Mandatory.
//
// v24 (2026-10-27, splash video): the splash video loads only while the
// splash is open, and this worker no longer touches video or range requests.
// social.html now loads social.js?v=29.
//
// Mandatory: a cached v23 social.js sets the splash video's src at boot, so
// once ViibeView's branding has a splash_video_url every returning visitor
// would download the whole clip on every open.
//
// v23 (2026-10-27, intro): a location screen in the intro (the browser's prompt
// no longer lands over it) and Settings → Replay the intro.
// social.html now loads social.js?v=28, social.css?v=22 and i18n.js?v=13.
//
// Mandatory: a cached v22 social.html has no location screen and no Replay
// item; a cached v22 i18n.js asks for translations ?v=23, which have none of
// the five new keys.
//
// v22 (2026-10-27, admin tools): create_social_post refuses a suspended member
// (20261027000001), and the app says so in the member's language.
// social.html now loads social.js?v=27 and i18n.js?v=12.
//
// Mandatory: a cached v21 social.js shows the server's English "Your account
// is suspended in this app" instead of the translated message; a cached v21
// i18n.js asks for translations ?v=22, which have no social.accountSuspended.
//
// v21 (2026-10-27, later): the share sheet, the composer, your profile and the
// location switcher redesigned; profiles can be shared (?member=). social.html
// now loads social.js?v=26, social.css?v=21, i18n.js?v=11 and
// venue-places.js?v=2.
//
// Mandatory in both pairings:
//   - cached v20 social.html has no #me-share-btn, #me-venues, the progress
//     card or the location switcher's list and button; new social.js reaches
//     for them and Share profile, Been to and the percentage are missing.
//   - new social.html against cached v20 social.js: Share profile calls a
//     shareMyProfile() that does not exist, and the location field's
//     suggestions never appear (venue-places.js?v=1 has no searchCities).
//
// v20 (2026-10-27): each Viibe adapts to its shape (portrait fills, a switch
// shows it whole), faster posting, the delete dialog, the venue image viewer,
// post pins open the venue. social.html now loads social.js?v=25,
// social.css?v=20 and i18n.js?v=10.
//
// Mandatory in both pairings:
//   - cached v19 social.html has no #image-viewer or #confirm-error; new
//     social.js's cover/logo taps and a failed delete's message go nowhere.
//   - new social.html against cached v19 social.js: no fit switch, and the
//     new CSS fills nothing (no data-fit is ever written), so every clip
//     shows with side bars again, which is the bug this release fixes.
//
// v19 (2026-10-14): one radius for the feed, the map and the lists (a slider),
// Map | List, search filters, Your interests, fresher GPS. social.html now
// loads social.js?v=24, social.css?v=19 and i18n.js?v=9.
//
// Mandatory in both pairings:
//   - cached v18 social.html has no #map-list, #search-filters-sheet or
//     #interests-sheet; new social.js's Map | List and Filters open nothing.
//   - new social.html against cached v18 social.js renders the radius sheet's
//     old buttons into a body the new CSS styles as a slider, and the owner's
//     new radius stops save values the old chip label never offered.
//
// v18 (2026-10-14): hide a Viibe, share, shared links. social.html now loads
// social.js?v=23, social.css?v=18 and i18n.js?v=8.
//
// Mandatory in both pairings:
//   - cached v17 social.html has no #share-sheet; new social.js's share
//     buttons would open nothing.
//   - new social.html against cached v17 social.js has a share sheet nobody
//     can open, and posts hidden while signed out reappear on every load.
//
// v17 (2026-10-14): the Viibe player. social.html now loads social.js?v=22,
// social.css?v=17, i18n.js?v=7 and venue-categories.js?v=2.
//
// Mandatory in both pairings:
//   - cached v16 social.html has no #viibe-viewer; new social.js would open a
//     tile into an element that does not exist, so tapping a Viibe on any
//     profile does nothing at all (the in-place expansion is gone).
//   - new social.html against cached v16 social.js keeps the 4:5 cover crop on
//     every profile, and the map search results stay invisible.
//
// v16 (2026-10-06): Jay's 15-item round — five tabs (Feed, Map, Search, Me,
// Settings), back-button navigation, the 7am feed reset, venue owners and
// flyers, phone-only 9:16 recording, the photo onboarding. social.html now
// loads social.js?v=21, social.css?v=16, social-auth.js?v=5 and i18n.js?v=6.
//
// Mandatory in both pairings:
//   - cached v15 social.html has #tab-profile and four nav items; new social.js
//     builds the Me tab into #tab-me, which does not exist there, and binds
//     the Settings listeners to ids the old tab still has — a half-wired app.
//   - new social.html against cached v15 social.js has a nav item for "me"
//     and "settings" that switchTab() knows nothing about, so two of the five
//     tabs open to a blank screen.
//
// v15 (2026-09-22): the five-phase ViibeView batch — Follow fixes, manual venue
// entry, post permanence, the venue page rebuild and the feed header strip.
// social.html now loads social.js?v=20, social.css?v=15 and i18n.js?v=5.
//
// Mandatory in BOTH pairings, and the venue page is the worst of them:
//   - cached v14 social.js against the new HTML renders the old card stack into
//     #venue-page-feed, which now carries .member-grid — a 3-column 9:16 grid
//     with full-width cards crammed into each cell.
//   - new social.js against cached v14 social.html finds no
//     #venue-page-feed-header, #venue-page-feed-divider or
//     #venue-page-followers at all, so hide-when-empty silently does nothing
//     and the follower count has nowhere to render.
//   - the home feed is worse still: new social.css makes .feed-panel a flex
//     column and DELETES the scrim and the light-on-dark colour overrides,
//     while cached v14 social.js still emits .feed-panel-scrim and
//     .feed-panel-info. The result is white text on a white strip — invisible,
//     with nothing in the console.
//
// v14 (2026-09-14): password-recovery landing. social.html now loads
// social-auth.js?v=4 and social.js?v=19. Mandatory, not cosmetic: cached v13
// social.js still calls SocialAuth.isRecoveryRedirect() to decide whether to
// open the reset view — against the new social-auth.js that is a deprecated
// stub returning false, so a returning PWA user clicking a recovery link would
// get the feed and no password form at all. The reverse pairing is worse:
// cached v13 social.html has no #reset-expired panel and no reset-close button
// for the new social.js to show, and it leaves detectSessionInUrl on, which is
// the race this release exists to remove.
//
// v13 (2026-09-09): egress work. social.html now loads social.js?v=18, and the
// venue page's post videos carry `data-src` instead of `src` — a returning PWA
// serving cached v12 social.js against the new HTML would render that grid with
// no hydration path at all, i.e. a column of black rectangles. Mandatory.
//
// v12 (2026-09-07): the ViibeView feed is now a full-screen scroll-snap surface
// reading get_venue_feed_v3. Mandatory, not cosmetic: cached v11 social.html
// still carries the OLD #load-more-trigger as a static sibling of
// #feed-container, and cached v11 social.js still scrolls on `window`. Pairing
// either with the new stylesheet gives a feed that renders but cannot paginate
// and whose back-to-top never appears — with nothing in the console.
//
// v11 (2026-09-04): app.html now reads member.is_me from the leaderboard and no
// longer renders email/phone. 20260904000008 already reshaped both RPCs in prod,
// so a returning PWA still serving cached v10 app.html would pair old client code
// with the new shapes — the "this is you" highlight silently off. Mandatory, not
// cosmetic.
const CACHE_NAME = 'royalty-rewards-v26';
const STATIC_CACHE = 'royalty-static-v26';
const DYNAMIC_CACHE = 'royalty-dynamic-v26';

// Static assets to cache on install.
//
// ⚠️ cache.addAll() is ALL-OR-NOTHING: one 404 in this list rejects the whole
// install and the service worker never activates. Every entry must exist.
//
// The social app precached /customer-app/manifest.json — the LOYALTY manifest,
// which describes a different app entirely ("Royalty Rewards", start_url
// app.html, "Scan to Earn" shortcuts). ViibeView's own manifest is the one the
// page links to and the one worth having offline.
const STATIC_ASSETS = [
    '/customer-app/app.html',
    '/customer-app/app.css',
    // '/customer-app/app.js' was removed on 2026-09-04: no HTML ever loaded it,
    // and it was the only caller of several RPCs revoked in 20260904000005,
    // which made it read like live code in a caller search. Deleting the file
    // and this line MUST happen together — see the all-or-nothing note above.
    '/customer-app/social.html',
    '/customer-app/social.css',
    '/customer-app/social.js',
    '/customer-app/manifest.json',
    '/customer-app/viibeview-manifest.json',
    '/customer-app/index.html'
];

// Install event - cache static assets
self.addEventListener('install', (event) => {
    console.log('[SW] Installing service worker...');

    event.waitUntil(
        caches.open(STATIC_CACHE)
            .then(cache => {
                console.log('[SW] Caching static assets');
                return cache.addAll(STATIC_ASSETS);
            })
            .then(() => {
                console.log('[SW] Static assets cached');
                return self.skipWaiting();
            })
            .catch(err => {
                console.error('[SW] Failed to cache static assets:', err);
            })
    );
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
    console.log('[SW] Activating service worker...');

    event.waitUntil(
        caches.keys()
            .then(cacheNames => {
                return Promise.all(
                    cacheNames
                        .filter(name => name !== STATIC_CACHE && name !== DYNAMIC_CACHE)
                        .map(name => {
                            console.log('[SW] Deleting old cache:', name);
                            return caches.delete(name);
                        })
                );
            })
            .then(() => {
                console.log('[SW] Service worker activated');
                return self.clients.claim();
            })
    );
});

// Fetch event - serve from cache, fall back to network
self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // Skip non-GET requests
    if (request.method !== 'GET') {
        return;
    }

    // Skip Supabase API calls - always go to network
    if (url.hostname.includes('supabase')) {
        return;
    }

    // Skip anything not served by this origin — Google Fonts, jsDelivr, tiles.
    //
    // Not an optimisation: re-issuing a cross-origin request through fetch()
    // CHANGES WHICH CSP DIRECTIVE GOVERNS IT. A <link rel="stylesheet"> to
    // fonts.googleapis.com is checked against style-src, which allows it; the
    // same URL fetched from inside a service worker is checked against
    // connect-src, which does not list it. So this handler took a request the
    // page was allowed to make and turned it into one the browser refused —
    // "Refused to connect because it violates the document's Content Security
    // Policy" — and then the .catch() below returned an uncached undefined,
    // which is the "Failed to convert value to 'Response'" TypeError.
    //
    // Returning without calling respondWith() hands the request back to the
    // browser untouched, which is what should have happened all along.
    if (url.origin !== self.location.origin) {
        return;
    }

    // Video and audio go straight to the network (2026-10-27, the splash video
    // is the first same-origin clip). Players ask for byte ranges, and
    // Cache.put() refuses the 206 that answers them, so the default branch
    // below would log a rejected put on every request, and its offline
    // fallback could only ever answer a video with the offline page.
    if (/\.(mp4|webm|mov|m4v|mp3|m4a)$/i.test(url.pathname) || request.headers.has('range')) {
        return;
    }

    // Handle navigation requests (HTML pages)
    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request)
                .then(response => {
                    // Clone and cache successful responses
                    if (response.ok) {
                        const responseClone = response.clone();
                        caches.open(DYNAMIC_CACHE)
                            .then(cache => cache.put(request, responseClone));
                    }
                    return response;
                })
                .catch(() => {
                    // Offline - serve from cache or the matching app shell.
                    //
                    // Two bugs lived here. The shell was hardcoded to
                    // app.html — the LOYALTY app — so a social-app URL fell
                    // back to a completely different product's markup. And
                    // caches.match() resolves undefined on a miss, so
                    // respondWith(undefined) threw "Failed to convert value to
                    // 'Response'" instead of degrading. Every branch now ends
                    // in a real Response.
                    const shell = url.pathname.includes('social')
                        ? '/customer-app/social.html'
                        : '/customer-app/app.html';

                    return caches.match(request)
                        .then(cachedResponse => cachedResponse || caches.match(shell))
                        .then(shellResponse => shellResponse || offlineResponse());
                })
        );
        return;
    }

    // Handle static assets (CSS, JS, images)
    if (isStaticAsset(url.pathname)) {
        event.respondWith(
            caches.match(request)
                .then(cachedResponse => {
                    if (cachedResponse) {
                        // Return cached version, but also fetch update in background
                        fetchAndCache(request, STATIC_CACHE);
                        return cachedResponse;
                    }
                    return fetchAndCache(request, STATIC_CACHE);
                })
        );
        return;
    }

    // Default: network first, cache fallback
    event.respondWith(
        fetch(request)
            .then(response => {
                if (response.ok) {
                    const responseClone = response.clone();
                    caches.open(DYNAMIC_CACHE)
                        .then(cache => cache.put(request, responseClone));
                }
                return response;
            })
            .catch(() =>
                // Same undefined-is-not-a-Response trap as the navigation
                // branch: a cache miss here used to reject the FetchEvent.
                caches.match(request).then(cached => cached || offlineResponse())
            )
    );
});

// Last resort when the network is gone and nothing is cached. respondWith()
// requires a Response — handing it undefined throws a TypeError that surfaces
// as an unhandled rejection and leaves the request failed rather than degraded.
function offlineResponse() {
    return new Response('', {
        status: 503,
        statusText: 'Offline',
        headers: { 'Content-Type': 'text/plain' }
    });
}

// Helper: Check if URL is a static asset
function isStaticAsset(pathname) {
    return /\.(css|js|png|jpg|jpeg|gif|svg|woff|woff2|ttf|eot|ico)$/.test(pathname);
}

// Helper: Fetch and cache a request.
// Never rejects: a rejected promise handed to respondWith() fails the request
// outright instead of degrading, which is how an offline CSS file used to take
// the whole response down.
function fetchAndCache(request, cacheName) {
    return fetch(request)
        .then(response => {
            if (response.ok) {
                const responseClone = response.clone();
                caches.open(cacheName)
                    .then(cache => cache.put(request, responseClone));
            }
            return response;
        })
        .catch(() => caches.match(request).then(cached => cached || offlineResponse()));
}

// Handle push notifications (future feature)
self.addEventListener('push', (event) => {
    if (!event.data) return;

    const data = event.data.json();
    const options = {
        body: data.body || '',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-72.png',
        tag: data.tag || 'default',
        data: {
            url: data.url || '/customer-app/app.html'
        }
    };

    event.waitUntil(
        self.registration.showNotification(data.title || 'Royalty Rewards', options)
    );
});

// Handle notification clicks
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const url = event.notification.data?.url || '/customer-app/app.html';

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true })
            .then(windowClients => {
                // Focus existing window if available
                for (const client of windowClients) {
                    if (client.url.includes('/customer-app/') && 'focus' in client) {
                        return client.focus();
                    }
                }
                // Open new window
                if (clients.openWindow) {
                    return clients.openWindow(url);
                }
            })
    );
});

// Background sync for offline actions (future feature)
self.addEventListener('sync', (event) => {
    if (event.tag === 'sync-points') {
        event.waitUntil(syncPendingPoints());
    }
});

// Sync pending points transactions when back online
async function syncPendingPoints() {
    // Future: Sync offline point transactions
    console.log('[SW] Syncing pending points transactions');
}
