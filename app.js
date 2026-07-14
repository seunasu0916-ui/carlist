// ==================== Supabase 설정 ====================
// Supabase URL / anon key는 별도 상수로 분리하여 관리한다.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_CONFIG = {
  url: 'https://vfkzzfhwqflnugjeohnm.supabase.co',
  publishableKey: 'sb_publishable_YerJ5b3rhhei4hIHDXJbLg_xvJrAb83',
};

const supabase = createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.publishableKey);

// ==================== 전역 상태 ====================
let vehicles = [];
let reservations = [];
let currentFloor = '지하1층';
let searchKeyword = '';

const ACTIVE_RESERVATION_STATUSES = ['예약됨', '대여중'];

// ==================== DOM 참조 ====================
const floorTabs = document.querySelectorAll('.floor-tab');
const modalOverlay = document.getElementById('modal-overlay');
const modalBody = document.getElementById('modal-body');
const modalCloseBtn = document.getElementById('modal-close-btn');
const reservationTbody = document.getElementById('reservation-tbody');
const searchInput = document.getElementById('search-input');
const toastEl = document.getElementById('toast');
const offlineBanner = document.getElementById('offline-banner');
const installBanner = document.getElementById('install-banner');
const installBannerText = document.getElementById('install-banner-text');
const installBannerBtn = document.getElementById('install-banner-btn');
const installBannerClose = document.getElementById('install-banner-close');

// ==================== 유틸 ====================
function formatDateTime(isoString) {
  if (!isoString) return '-';
  const d = new Date(isoString);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toDatetimeLocalValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

let toastTimer = null;
function showToast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  toastEl.classList.toggle('error', isError);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add('hidden');
  }, 3200);
}

function openModal(html) {
  modalBody.innerHTML = html;
  modalOverlay.classList.remove('hidden');
}

function closeModal() {
  modalOverlay.classList.add('hidden');
  modalBody.innerHTML = '';
}

modalCloseBtn.addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => {
  if (e.target === modalOverlay) closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
});

// ==================== 상태 계산 로직 ====================
function findActiveReservation(vehicleId) {
  const now = new Date();
  return reservations.find((r) => {
    if (r.vehicle_id !== vehicleId) return false;
    if (!ACTIVE_RESERVATION_STATUSES.includes(r.status)) return false;
    const start = new Date(r.start_at);
    const end = new Date(r.expected_end_at);
    return now >= start && now < end;
  });
}

function computeSlotState(vehicle) {
  if (vehicle.status === '정비중') {
    return { state: 'maintenance', reservation: null };
  }
  const activeReservation = findActiveReservation(vehicle.id);
  if (activeReservation) {
    return { state: 'inuse', reservation: activeReservation };
  }
  return { state: 'available', reservation: null };
}

// ==================== 평면도 렌더링 ====================
function renderFloorplan() {
  renderFloorSlots('지하1층', 'slots-B1-top', 'slots-B1-bottom');
  renderFloorSlots('지하2층', 'slots-B2-top', 'slots-B2-bottom');
}

function renderFloorSlots(floor, topContainerId, bottomContainerId) {
  const topContainer = document.getElementById(topContainerId);
  const bottomContainer = document.getElementById(bottomContainerId);
  topContainer.innerHTML = '';
  bottomContainer.innerHTML = '';

  const floorVehicles = vehicles.filter((v) => v.floor === floor);
  const bySlot = new Map(floorVehicles.map((v) => [v.slot_number, v]));

  for (let slotNumber = 1; slotNumber <= 10; slotNumber++) {
    const container = slotNumber <= 5 ? topContainer : bottomContainer;
    const vehicle = bySlot.get(slotNumber);
    container.appendChild(buildSlotElement(slotNumber, vehicle));
  }
}

function buildSlotElement(slotNumber, vehicle) {
  const el = document.createElement('div');

  if (!vehicle) {
    el.className = 'slot empty-slot';
    el.innerHTML = `<span class="slot-number">${slotNumber}</span><span>빈 구획</span>`;
    return el;
  }

  const { state, reservation } = computeSlotState(vehicle);
  const stateClassMap = {
    available: 'status-available',
    inuse: 'status-inuse',
    maintenance: 'status-maintenance',
  };
  const stateLabelMap = {
    available: '운행가능',
    inuse: '사용중',
    maintenance: '정비중',
  };

  el.className = `slot ${stateClassMap[state]}`;
  if (state === 'available') {
    el.classList.add('clickable');
  } else {
    el.classList.add('clickable'); // inuse/maintenance도 클릭 시 정보 패널 표시
  }

  el.innerHTML = `
    <span class="slot-number">${slotNumber}</span>
    <span class="plate">${escapeHtml(vehicle.plate_number)}</span>
    <span class="model">${escapeHtml(vehicle.model || '')}</span>
    <span class="status-badge">${stateLabelMap[state]}</span>
  `;

  el.addEventListener('click', () => {
    if (state === 'available') {
      openReservationModal(vehicle);
    } else if (state === 'inuse') {
      openReadonlyModal(vehicle, reservation, 'inuse');
    } else {
      openReadonlyModal(vehicle, null, 'maintenance');
    }
  });

  return el;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==================== 예약 모달 (운행가능 슬롯) ====================
function openReservationModal(vehicle) {
  const now = new Date();
  const defaultStart = new Date(now.getTime() + 30 * 60 * 1000); // 30분 뒤
  const defaultEnd = new Date(defaultStart.getTime() + 2 * 60 * 60 * 1000); // +2시간

  const html = `
    <h3>차량 예약 — ${escapeHtml(vehicle.plate_number)}</h3>
    <div class="info-grid">
      <div><span class="label">차종</span> ${escapeHtml(vehicle.model || '-')}</div>
      <div><span class="label">연식</span> ${vehicle.year || '-'}</div>
      <div><span class="label">색상</span> ${escapeHtml(vehicle.color || '-')}</div>
      <div><span class="label">정원</span> ${vehicle.capacity ? vehicle.capacity + '인승' : '-'}</div>
      <div><span class="label">연료</span> ${escapeHtml(vehicle.fuel_type || '-')}</div>
      <div><span class="label">관리부서</span> ${escapeHtml(vehicle.department || '-')}</div>
      <div class="full"><span class="label">비고</span> ${escapeHtml(vehicle.note || '없음')}</div>
    </div>
    <div id="reservation-form-error"></div>
    <form id="reservation-form">
      <div class="form-group">
        <label for="reserver_name">예약자명 *</label>
        <input type="text" id="reserver_name" required />
      </div>
      <div class="form-group">
        <label for="department">부서 *</label>
        <input type="text" id="department" required />
      </div>
      <div class="form-group">
        <label for="purpose">대여목적</label>
        <textarea id="purpose" placeholder="예: 거래처 방문"></textarea>
      </div>
      <div class="form-group">
        <label for="start_at">출발일시 *</label>
        <input type="datetime-local" id="start_at" required value="${toDatetimeLocalValue(defaultStart)}" />
      </div>
      <div class="form-group">
        <label for="expected_end_at">반납예정일시 *</label>
        <input type="datetime-local" id="expected_end_at" required value="${toDatetimeLocalValue(defaultEnd)}" />
      </div>
      <button type="submit" class="submit-btn" id="reservation-submit-btn">예약하기</button>
    </form>
  `;

  openModal(html);

  const form = document.getElementById('reservation-form');
  form.addEventListener('submit', (e) => handleReservationSubmit(e, vehicle));
}

async function handleReservationSubmit(e, vehicle) {
  e.preventDefault();
  const errorBox = document.getElementById('reservation-form-error');
  errorBox.innerHTML = '';

  const reserverName = document.getElementById('reserver_name').value.trim();
  const department = document.getElementById('department').value.trim();
  const purpose = document.getElementById('purpose').value.trim();
  const startAtRaw = document.getElementById('start_at').value;
  const endAtRaw = document.getElementById('expected_end_at').value;

  if (!reserverName || !department || !startAtRaw || !endAtRaw) {
    errorBox.innerHTML = `<div class="form-error">필수 항목을 모두 입력해주세요.</div>`;
    return;
  }

  const startAt = new Date(startAtRaw);
  const endAt = new Date(endAtRaw);

  if (endAt <= startAt) {
    errorBox.innerHTML = `<div class="form-error">반납예정일시는 출발일시보다 늦어야 합니다.</div>`;
    return;
  }

  const submitBtn = document.getElementById('reservation-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = '처리 중...';

  const { error } = await supabase.from('vehicle_reservations').insert({
    vehicle_id: vehicle.id,
    reserver_name: reserverName,
    department,
    purpose,
    start_at: startAt.toISOString(),
    expected_end_at: endAt.toISOString(),
    status: '예약됨',
  });

  if (error) {
    console.error(error);
    submitBtn.disabled = false;
    submitBtn.textContent = '예약하기';
    if (error.code === '23P01') {
      errorBox.innerHTML = `<div class="form-error">이미 예약된 시간대입니다. 다른 시간을 선택해주세요.</div>`;
    } else {
      errorBox.innerHTML = `<div class="form-error">예약 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.</div>`;
    }
    return;
  }

  closeModal();
  showToast('예약이 완료되었습니다.');
  await loadAllData();
}

// ==================== 읽기 전용 모달 (사용중 / 정비중) ====================
function openReadonlyModal(vehicle, reservation, kind) {
  let bodyHtml = '';

  if (kind === 'maintenance') {
    bodyHtml = `
      <h3>정비중 — ${escapeHtml(vehicle.plate_number)}</h3>
      <div class="readonly-panel">
        <span class="status-line maintenance">정비중</span>
        <div class="info-grid">
          <div><span class="label">차종</span> ${escapeHtml(vehicle.model || '-')}</div>
          <div><span class="label">관리부서</span> ${escapeHtml(vehicle.department || '-')}</div>
          <div class="full"><span class="label">비고</span> ${escapeHtml(vehicle.note || '없음')}</div>
        </div>
        <p>현재 정비 중인 차량으로 예약할 수 없습니다.</p>
      </div>
    `;
  } else {
    bodyHtml = `
      <h3>사용중 — ${escapeHtml(vehicle.plate_number)}</h3>
      <div class="readonly-panel">
        <span class="status-line inuse">${reservation ? reservation.status : '사용중'}</span>
        <div class="info-grid">
          <div><span class="label">차종</span> ${escapeHtml(vehicle.model || '-')}</div>
          <div><span class="label">예약자</span> ${reservation ? escapeHtml(reservation.reserver_name) : '-'}</div>
          <div><span class="label">부서</span> ${reservation ? escapeHtml(reservation.department || '-') : '-'}</div>
          <div class="full"><span class="label">목적</span> ${reservation ? escapeHtml(reservation.purpose || '-') : '-'}</div>
          <div class="full"><span class="label">출발</span> ${reservation ? formatDateTime(reservation.start_at) : '-'}</div>
          <div class="full"><span class="label">반납예정</span> ${reservation ? formatDateTime(reservation.expected_end_at) : '-'}</div>
        </div>
        <p>현재 사용 중인 차량으로 예약할 수 없습니다.</p>
      </div>
    `;
  }

  openModal(bodyHtml);
}

// ==================== 예약 현황 테이블 렌더링 ====================
function renderReservationTable() {
  const vehicleById = new Map(vehicles.map((v) => [v.id, v]));

  let filtered = reservations.slice();
  if (searchKeyword) {
    const kw = searchKeyword.toLowerCase();
    filtered = filtered.filter((r) => (r.reserver_name || '').toLowerCase().includes(kw));
  }

  filtered.sort((a, b) => new Date(b.start_at) - new Date(a.start_at));

  if (filtered.length === 0) {
    reservationTbody.innerHTML = `<tr><td colspan="8" class="empty-row">예약 내역이 없습니다.</td></tr>`;
    return;
  }

  reservationTbody.innerHTML = filtered
    .map((r) => {
      const vehicle = vehicleById.get(r.vehicle_id);
      const plate = vehicle ? vehicle.plate_number : '-';
      const badgeClass = `badge-${r.status}`;
      let actions = '';

      if (r.status === '예약됨') {
        actions += `<button class="action-btn start" data-action="start" data-id="${r.id}">출차(대여 시작)</button>`;
        actions += `<button class="action-btn cancel" data-action="cancel" data-id="${r.id}">예약 취소</button>`;
      } else if (r.status === '대여중') {
        actions += `<button class="action-btn return" data-action="return" data-id="${r.id}">반납</button>`;
      } else {
        actions = '-';
      }

      return `
        <tr>
          <td>${escapeHtml(r.reservation_code || '-')}</td>
          <td>${escapeHtml(plate)}</td>
          <td>${escapeHtml(r.reserver_name)}</td>
          <td>${escapeHtml(r.department || '-')}</td>
          <td>${escapeHtml(r.purpose || '-')}</td>
          <td>${formatDateTime(r.start_at)} ~ ${formatDateTime(r.expected_end_at)}</td>
          <td><span class="status-badge-table ${badgeClass}">${escapeHtml(r.status)}</span></td>
          <td>${actions}</td>
        </tr>
      `;
    })
    .join('');
}

reservationTbody.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;

  const action = btn.dataset.action;
  const id = btn.dataset.id;
  btn.disabled = true;

  try {
    if (action === 'start') {
      const { error } = await supabase
        .from('vehicle_reservations')
        .update({ status: '대여중' })
        .eq('id', id);
      if (error) throw error;
      showToast('출차 처리되었습니다.');
    } else if (action === 'return') {
      const { error } = await supabase
        .from('vehicle_reservations')
        .update({ status: '반납완료', returned_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
      showToast('반납 처리되었습니다.');
    } else if (action === 'cancel') {
      const { error } = await supabase
        .from('vehicle_reservations')
        .update({ status: '취소' })
        .eq('id', id);
      if (error) throw error;
      showToast('예약이 취소되었습니다.');
    }
    await loadAllData();
  } catch (err) {
    console.error(err);
    showToast('처리 중 오류가 발생했습니다.', true);
    btn.disabled = false;
  }
});

searchInput.addEventListener('input', (e) => {
  searchKeyword = e.target.value.trim();
  renderReservationTable();
});

// ==================== 층 탭 전환 ====================
floorTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    currentFloor = tab.dataset.floor;
    floorTabs.forEach((t) => {
      const isActive = t === tab;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', String(isActive));
    });
    document.querySelectorAll('.floorplan').forEach((fp) => {
      fp.classList.toggle('active', fp.dataset.floor === currentFloor);
    });
  });
});

// ==================== 데이터 로드 ====================
async function loadAllData() {
  const [{ data: vehicleData, error: vehicleError }, { data: reservationData, error: reservationError }] =
    await Promise.all([
      supabase.from('vehicles').select('*').order('floor', { ascending: true }).order('slot_number', { ascending: true }),
      supabase.from('vehicle_reservations').select('*').order('start_at', { ascending: false }),
    ]);

  if (vehicleError) {
    console.error(vehicleError);
    showToast('차량 정보를 불러오지 못했습니다.', true);
  } else {
    vehicles = vehicleData || [];
  }

  if (reservationError) {
    console.error(reservationError);
    showToast('예약 정보를 불러오지 못했습니다.', true);
  } else {
    reservations = reservationData || [];
  }

  // 오프라인 상태이거나 두 요청 중 하나라도 실패했으면(서비스워커가 캐시된 마지막 응답을 반환했을 가능성 포함)
  // "오프라인 · 마지막 데이터 표시" 배너를 보여준다. 둘 다 정상이면 배너를 숨긴다.
  if (!navigator.onLine || vehicleError || reservationError) {
    showOfflineBanner();
  } else {
    hideOfflineBanner();
  }

  renderFloorplan();
  renderReservationTable();
}

// ==================== Realtime 구독 ====================
function subscribeRealtime() {
  supabase
    .channel('carlist-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'vehicles' }, () => {
      loadAllData();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'vehicle_reservations' }, () => {
      loadAllData();
    })
    .subscribe();
}

// ==================== 오프라인 배너 ====================
function showOfflineBanner() {
  if (offlineBanner) offlineBanner.classList.remove('hidden');
}

function hideOfflineBanner() {
  if (offlineBanner) offlineBanner.classList.add('hidden');
}

window.addEventListener('online', () => {
  hideOfflineBanner();
  loadAllData();
});

window.addEventListener('offline', () => {
  showOfflineBanner();
});

// ==================== 서비스워커 등록 (오프라인 지원) ====================
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.error('서비스워커 등록 실패:', err);
    });
  } catch (err) {
    console.error('서비스워커 등록 중 오류:', err);
  }
}

// ==================== "홈 화면에 추가" 설치 배너 ====================
const INSTALL_BANNER_DISMISSED_KEY = 'carlist_install_banner_dismissed';
let deferredInstallPrompt = null;

function isStandaloneMode() {
  const mqStandalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = window.navigator.standalone === true;
  return Boolean(mqStandalone || iosStandalone);
}

function isIosSafari() {
  const ua = window.navigator.userAgent || '';
  const isIos = /iphone|ipad|ipod/i.test(ua);
  const isSafari = /safari/i.test(ua) && !/crios|fxios|edgios|opios/i.test(ua);
  return isIos && isSafari;
}

function isInstallBannerDismissed() {
  try {
    return localStorage.getItem(INSTALL_BANNER_DISMISSED_KEY) === '1';
  } catch (err) {
    return false;
  }
}

function dismissInstallBanner() {
  try {
    localStorage.setItem(INSTALL_BANNER_DISMISSED_KEY, '1');
  } catch (err) {
    // localStorage 접근 불가 시 무시(배너는 이번 세션에서만 다시 안 뜨도록 DOM 상태로 처리)
  }
  hideInstallBanner();
}

function hideInstallBanner() {
  if (installBanner) installBanner.classList.add('hidden');
  document.body.classList.remove('install-banner-visible');
}

function showInstallBanner({ withInstallButton }) {
  if (!installBanner) return;
  if (isStandaloneMode() || isInstallBannerDismissed()) return;

  if (withInstallButton) {
    installBannerText.textContent = '홈 화면에 추가하고 더 빠르게 이용해보세요';
    installBannerBtn.classList.remove('hidden');
  } else {
    installBannerText.textContent = 'Safari 하단 공유 버튼을 누르고 \'홈 화면에 추가\'를 선택하세요';
    installBannerBtn.classList.add('hidden');
  }

  installBanner.classList.remove('hidden');
  document.body.classList.add('install-banner-visible');
}

function initInstallBanner() {
  if (!installBanner) return;
  if (isStandaloneMode() || isInstallBannerDismissed()) return;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    showInstallBanner({ withInstallButton: true });
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    dismissInstallBanner();
  });

  // beforeinstallprompt를 지원하지 않는 iOS Safari는 안내 문구만 노출
  if (isIosSafari()) {
    showInstallBanner({ withInstallButton: false });
  }

  installBannerBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    installBannerBtn.disabled = true;
    deferredInstallPrompt.prompt();
    try {
      await deferredInstallPrompt.userChoice;
    } finally {
      deferredInstallPrompt = null;
      hideInstallBanner();
      installBannerBtn.disabled = false;
    }
  });

  installBannerClose.addEventListener('click', () => {
    dismissInstallBanner();
  });
}

// ==================== 초기화 ====================
async function init() {
  if (!navigator.onLine) {
    showOfflineBanner();
  }
  registerServiceWorker();
  initInstallBanner();
  await loadAllData();
  subscribeRealtime();
  // 예약 시작/종료 시각 도래에 따라 슬롯 상태가 바뀔 수 있으므로 주기적으로 다시 계산해서 렌더링
  setInterval(() => {
    renderFloorplan();
  }, 30000);
}

init();
