// ==================== Car List 서비스워커 ====================
// 오프라인 지원: 앱 셸(정적 파일)은 cache-first + 백그라운드 갱신,
// Supabase REST(GET) 응답은 런타임 캐시에 저장해두고 오프라인일 때 마지막 응답을 반환한다.
// 버전을 올리면(CACHE_VERSION 변경) activate 단계에서 이전 캐시가 자동 정리된다.

const CACHE_VERSION = 'v1';
const PRECACHE_NAME = `carlist-precache-${CACHE_VERSION}`;
const RUNTIME_API_CACHE_NAME = `carlist-runtime-api-${CACHE_VERSION}`;

const CURRENT_CACHES = [PRECACHE_NAME, RUNTIME_API_CACHE_NAME];

// 앱 셸(정적 자산) — install 시 미리 캐시
const PRECACHE_URLS = [
  './',
  './index.html',
  './app.js',
  './styles.css',
  './manifest.json',
  './assets/icon/icon-192.png',
  './assets/icon/icon-512.png',
];

// ==================== install: 앱 셸 precache ====================
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(PRECACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

// ==================== activate: 이전 버전 캐시 정리 ====================
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name.startsWith('carlist-') && !CURRENT_CACHES.includes(name))
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

// ==================== 유틸 ====================
function isSupabaseApiRequest(url) {
  return url.hostname.endsWith('supabase.co');
}

function isStaticAssetRequest(request, url) {
  // 같은 origin의 GET 요청(네비게이션 포함)만 앱 셸 캐시 대상으로 취급
  return url.origin === self.location.origin && request.method === 'GET';
}

// ==================== fetch 핸들러 ====================
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    // POST/PATCH/DELETE 등 쓰기 요청은 캐싱하지 않고 네트워크에 그대로 맡긴다(오프라인이면 실패하도록 둠).
    return;
  }

  const url = new URL(request.url);

  // Supabase REST API GET 요청(vehicles, vehicle_reservations 조회 등):
  // 런타임 캐시에 저장해두고, 네트워크 실패 시 마지막 캐시 응답을 반환한다.
  if (isSupabaseApiRequest(url)) {
    event.respondWith(networkFirstWithCacheFallback(request));
    return;
  }

  // 같은 origin 정적 파일(내비게이션 요청 포함): cache-first, 네트워크 성공 시 캐시 갱신(stale-while-revalidate)
  if (isStaticAssetRequest(request, url)) {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});

// Supabase 조회(GET) 요청: 네트워크 우선 시도 → 성공 시 캐시 갱신, 실패 시 캐시된 마지막 응답 반환
async function networkFirstWithCacheFallback(request) {
  const cache = await caches.open(RUNTIME_API_CACHE_NAME);
  try {
    const networkResponse = await fetch(request);
    if (networkResponse && networkResponse.ok) {
      cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (err) {
    const cachedResponse = await cache.match(request);
    if (cachedResponse) {
      return cachedResponse;
    }
    throw err;
  }
}

// 정적 파일: 캐시에 있으면 즉시 반환하면서 백그라운드로 네트워크 요청 후 캐시 갱신
async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(PRECACHE_NAME);
  const cachedResponse = await cache.match(request, { ignoreSearch: true });

  const networkFetch = fetch(request)
    .then((networkResponse) => {
      if (networkResponse && networkResponse.ok) {
        cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    })
    .catch(() => null);

  if (cachedResponse) {
    // 캐시된 화면(마지막 화면)을 즉시 보여주고, 네트워크 응답은 백그라운드에서 캐시만 갱신.
    // waitUntil로 등록해야 응답을 반환한 뒤에도 SW가 종료되지 않고 백그라운드 갱신이 끝까지 실행된다.
    event.waitUntil(networkFetch);
    return cachedResponse;
  }

  const networkResponse = await networkFetch;
  if (networkResponse) return networkResponse;

  // 네트워크도 실패하고 캐시도 없는 경우, 내비게이션 요청이면 최소한 index.html이라도 반환 시도
  if (request.mode === 'navigate') {
    const fallback = await cache.match('./index.html');
    if (fallback) return fallback;
  }

  return Response.error();
}
