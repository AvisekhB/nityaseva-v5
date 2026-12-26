import { requireAuth, signOut } from './auth.js';
import { callApi } from './dataService.js';

let currentProfile = null;
let allWorkOrders = [];
let activeWO = null;
let timerInterval = null;
let visitStartTime = null;
let cvActiveTab = 'PENDING';
let isReportSavedForActiveWO = false;

function setText(id, text) { const el = document.getElementById(id); if (el) el.textContent = text ?? ''; }
function setHTML(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html ?? ''; }
function show(id) { document.getElementById(id)?.classList.remove('hidden'); }
function hide(id) { document.getElementById(id)?.classList.add('hidden'); }

async function init() {
  try {
    currentProfile = await requireAuth('carevisit');
    if (!currentProfile) return;

    const staffId = currentProfile.companion_id || currentProfile.userId || 'ID-XXXX';
    setText('cv-name-display', currentProfile.full_name || 'Care Visitor');
    setText('cv-id-display', staffId);
    setText('cv-name-profile', currentProfile.full_name || 'Care Visitor');
    setText('cv-role-profile', `ID: ${staffId}`);
    setText('cv-age', currentProfile.age || '--');
    setText('cv-exp', currentProfile.experience || '--');
    setText('cv-role', currentProfile.roleName || currentProfile.role || 'Care Visitor');
    setText('cv-phone', currentProfile.phone || '--');

    if (currentProfile.photo_url && String(currentProfile.photo_url).length > 20) {
      renderAvatar(currentProfile.photo_url);
    }

    document.getElementById('btn-logout')?.addEventListener('click', signOut);

    setupAvatarUpload();
    setupRouteTabs();
    setupSosHandlers();
    setupModalCloseButtons();
    setupStartVisitFlow();
    setupCockpitActions();
    setupEndVisitFlow();
    setupVisitReportForm();

    await loadWorkOrders(staffId);
    await initAttendanceWidget_();
  } catch (err) {
    console.error('Care Visit Portal Init Error:', err);
    setHTML('route-list-container', `<p style="color:#dc2626; text-align:center;">Failed to load: ${err.message}</p>`);
  }
}

async function getDeviceLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude.toFixed(6), lng: pos.coords.longitude.toFixed(6), accuracy: Math.round(pos.coords.accuracy) }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 8000 }
    );
  });
}


    async function reverseGeocode_(lat, lng) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`);
    const data = await res.json();
    return data.display_name || `${lat}, ${lng}`;
  } catch (e) {
    return `${lat}, ${lng}`;
  }
}

// -------------------------------------------------------------
// ATTENDANCE WIDGET (single source of truth, same pattern as nurse.js)
// -------------------------------------------------------------
async function handleStartDay() {
  const btn = document.getElementById('btn-start-day');
  btn.disabled = true;
  btn.textContent = '⏳ Fetching location...';

  const geo = await getDeviceLocation();
  if (!geo) {
    alert('Could not get GPS location. Please enable location permission and try again.');
    btn.disabled = false;
    btn.textContent = '📅 START DAY';
    return;
  }

  const address = await reverseGeocode_(geo.lat, geo.lng);

  try {
    const res = await callApi('logGeoAttendance', { type: 'START', lat: geo.lat, lng: geo.lng, address });
    setText('att-in-location', res.address);
    setText('att-in-time', `${res.date} ${res.time}`);

    btn.classList.add('btn-done-blur');
    btn.disabled = true;
    btn.textContent = '📅 START DAY';

    const endBtn = document.getElementById('btn-end-day');
    if (endBtn) { endBtn.disabled = false; endBtn.style.opacity = '1'; }
  } catch (err) {
    alert('Error starting day: ' + err.message);
    btn.disabled = false;
    btn.textContent = '📅 START DAY';
  }
}

async function handleEndDay() {
  const btn = document.getElementById('btn-end-day');
  btn.disabled = true;
  btn.textContent = '⏳ Fetching location...';

  const geo = await getDeviceLocation();
  if (!geo) {
    alert('Could not get GPS location. Please enable location permission and try again.');
    btn.disabled = false;
    btn.textContent = '📅 END DAY';
    return;
  }

  const address = await reverseGeocode_(geo.lat, geo.lng);

  try {
    const res = await callApi('logGeoAttendance', { type: 'END', lat: geo.lat, lng: geo.lng, address });
    setText('att-out-location', res.address);
    setText('att-out-time', `${res.date} ${res.time}`);

    btn.classList.add('btn-done-blur');
    btn.disabled = true;
    btn.textContent = '📅 END DAY';
  } catch (err) {
    alert('Error ending day: ' + err.message);
    btn.disabled = false;
    btn.textContent = '📅 END DAY';
  }
}

async function initAttendanceWidget_() {
  const startBtn = document.getElementById('btn-start-day');
  const endBtn = document.getElementById('btn-end-day');

  if (startBtn) startBtn.addEventListener('click', handleStartDay);
  if (endBtn) endBtn.addEventListener('click', handleEndDay);
  if (endBtn) { endBtn.disabled = true; endBtn.style.opacity = '0.5'; }

  try {
    const status = await callApi('getTodayGeoStatus');

    if (status.started) {
      setText('att-in-location', status.start.address);
      setText('att-in-time', `${status.start.date} ${status.start.time}`);
      if (startBtn) { startBtn.classList.add('btn-done-blur'); startBtn.disabled = true; }
      if (endBtn) { endBtn.disabled = false; endBtn.style.opacity = '1'; }
    }

    if (status.ended) {
      setText('att-out-location', status.end.address);
      setText('att-out-time', `${status.end.date} ${status.end.time}`);
      if (endBtn) { endBtn.classList.add('btn-done-blur'); endBtn.disabled = true; }
    }
  } catch (e) {
    console.warn('Could not load attendance status:', e);
  }
}

// -------------------------------------------------------------
// PROFILE PHOTO UPLOAD
// -------------------------------------------------------------
function setupAvatarUpload() {
  const input = document.getElementById('cv-photo-input');
  if (!input) return;

  const trigger = document.getElementById('btn-cv-avatar');
  if (trigger) {
    trigger.style.cursor = 'pointer';
    trigger.onclick = () => input.click();
  }

  input.onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = async () => {
        const canvas = document.createElement('canvas');
        const MAX = 150;
        let w = img.width, h = img.height;
        if (w > h) { if (w > MAX) { h = Math.round(h * (MAX / w)); w = MAX; } }
        else { if (h > MAX) { w = Math.round(w * (MAX / h)); h = MAX; } }
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const base64 = canvas.toDataURL('image/jpeg', 0.7);

        renderAvatar(base64);

        const staffId = currentProfile.companion_id || currentProfile.userId;
        if (!staffId) return alert('Staff ID not found. Could not save photo.');

        try {
          const res = await callApi('updateCareVisitorPhoto', { staffId, photoData: base64 });
          if (res && res.success) alert('✓ Profile photo saved successfully!');
        } catch (err) {
          alert('Photo save failed: ' + err.message);
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };
}

function renderAvatar(base64) {
  if (!base64) return;
  const el = document.getElementById('btn-cv-avatar');
  if (el) el.innerHTML = `<img src="${base64}" alt="Photo" style="width:100%; height:100%; object-fit:cover; border-radius:50%; display:block;">`;
}

// -------------------------------------------------------------
// LOAD & RENDER WORK ORDERS
// -------------------------------------------------------------
function setupRouteTabs() {
  const btnPending = document.getElementById('cv-tab-pending');
  const btnComplete = document.getElementById('cv-tab-complete');
  btnPending?.addEventListener('click', () => { cvActiveTab = 'PENDING'; btnPending.classList.add('active'); btnComplete.classList.remove('active'); renderRouteList(); });
  btnComplete?.addEventListener('click', () => { cvActiveTab = 'COMPLETE'; btnComplete.classList.add('active'); btnPending.classList.remove('active'); renderRouteList(); });
}

async function loadWorkOrders(staffId) {
  try {
    const data = await callApi('getCareVisitDashboard', { staffId });
    allWorkOrders = (data && data.workOrders) || [];
    renderRouteList();
  } catch (err) {
    setHTML('route-list-container', `<p style="color:#dc2626;">Error: ${err.message}</p>`);
  }
}

function renderRouteList() {
  const container = document.getElementById('route-list-container');
  if (!container) return;

  let filtered = allWorkOrders.filter(w => {
    const st = String(w.status || '').toUpperCase();
    if (cvActiveTab === 'PENDING') return ['SCHEDULED', 'UNSCHEDULED', 'IN_PROGRESS'].includes(st);
    return ['COMPLETE', 'CLOSE'].includes(st);
  });

  setText('route-count-badge', `${filtered.length} ${cvActiveTab === 'PENDING' ? 'Active' : 'Completed'}`);

  if (filtered.length === 0) {
    container.innerHTML = `<p style="text-align:center; color:#94a3b8; padding:20px 0;">No ${cvActiveTab.toLowerCase()} visits found.</p>`;
    return;
  }

  container.innerHTML = filtered.map(wo => {
    const st = String(wo.status || '').toUpperCase();
    const badgeClass = st === 'IN_PROGRESS' ? 'badge-in_progress' : (['COMPLETE', 'CLOSE'].includes(st) ? 'badge-complete' : 'badge-scheduled');
    const displayTime = wo.scheduled_at ? new Date(wo.scheduled_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '-';
    const typeLabel = wo.type === 'EmotionalCareVisit' ? '💛 Emotional Care' : '🗂️ Care Manager';

    return `
      <div class="visit-card-item" data-id="${wo.work_order_id}">
        <div class="visit-card-top">
          <span class="visit-senior-name">${wo.senior_name || wo.senior_id}</span>
          <span class="status-badge ${badgeClass}">${wo.status}</span>
        </div>
        <div class="visit-meta-row">${typeLabel}</div>
        <div class="visit-meta-row">📍 ${wo.senior_address || 'Address on file'}</div>
        <div class="visit-meta-row">🕐 ${displayTime}</div>
        <div class="visit-meta-row">🆔 ${wo.work_order_id}</div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.visit-card-item').forEach(card => {
    card.onclick = () => {
      const match = allWorkOrders.find(w => w.work_order_id === card.getAttribute('data-id'));
      if (match) openVisitFlow(match);
    };
  });
}

// -------------------------------------------------------------
// VISIT FLOW: START OTP → COCKPIT → REPORT → END OTP
// -------------------------------------------------------------
function openVisitFlow(wo) {
  activeWO = wo;
  const st = String(wo.status || '').toUpperCase();
  if (st === 'COMPLETE' || st === 'CLOSE') {
    alert(`✅ Visit for ${wo.senior_name || wo.senior_id} has already been completed.`);
    return;
  }
  st === 'IN_PROGRESS' ? openCockpit(wo) : openStartVisitSheet(wo);
}

function openStartVisitSheet(wo) {
  setText('start-sheet-senior-name', wo.senior_name || wo.senior_id);
  const input = document.getElementById('input-start-code');
  if (input) input.value = '';
  show('start-visit-overlay');
}

async function openCockpit(wo) {
  if (!activeWO || activeWO.work_order_id !== wo.work_order_id) {
    isReportSavedForActiveWO = false;
  }
  activeWO = wo;

  setText('cockpit-senior-name', wo.senior_name || wo.senior_id);
  setText('cockpit-service-sub', wo.type === 'EmotionalCareVisit' ? '💛 Emotional Care Visit' : '🗂️ Care Manager Visit');

  // Toggle visit-type-specific form sections
  const isEmotional = wo.type === 'EmotionalCareVisit';
  document.getElementById('emotional-fields')?.classList.toggle('hidden', !isEmotional);
  document.getElementById('care-manager-fields')?.classList.toggle('hidden', isEmotional);
  document.getElementById('preferences-box')?.classList.toggle('hidden', !isEmotional);

  if (isEmotional) await loadPreferences(wo.senior_id);

  visitStartTime = wo.start_verified_at ? new Date(wo.start_verified_at) : new Date();
  setText('timer-started-at', 'started ' + visitStartTime.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }));
  startLiveTimer();

  show('cockpit-overlay');
}

function startLiveTimer() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    const diff = Math.floor((Date.now() - visitStartTime.getTime()) / 1000);
    setText('live-timer-display', new Date(diff * 1000).toISOString().substr(11, 8));
  }, 1000);
}

function stopLiveTimer() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
}

// -------------------------------------------------------------
// SENIOR PREFERENCES (Emotional Care only)
// -------------------------------------------------------------
async function loadPreferences(seniorId) {
  const list = document.getElementById('preferences-list');
  if (list) list.innerHTML = '<span style="color:#94a3b8; font-size:12px;">Loading...</span>';

  try {
    const prefs = await callApi('getSeniorPreferences', { seniorId });
    if (!prefs || prefs.length === 0) {
      list.innerHTML = '<span style="color:#94a3b8; font-size:12px;">No preferences recorded yet. Add some below!</span>';
      return;
    }
    list.innerHTML = prefs.map(p => `<span class="pref-tag">💛 ${p.preference_text}</span>`).join('');
  } catch (err) {
    list.innerHTML = `<span style="color:#dc2626; font-size:12px;">Could not load: ${err.message}</span>`;
  }
}

document.getElementById('btn-add-preference')?.addEventListener('click', async () => {
  const input = document.getElementById('new-preference-input');
  const text = input?.value.trim();
  if (!text || !activeWO) return;

  try {
    await callApi('saveSeniorPreference', { seniorId: activeWO.senior_id, preferenceText: text });
    input.value = '';
    await loadPreferences(activeWO.senior_id);
  } catch (err) {
    alert('Could not save preference: ' + err.message);
  }
});

// -------------------------------------------------------------
// VISIT REPORT FORM
// -------------------------------------------------------------
function setupVisitReportForm() {
  document.getElementById('care-visit-report-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '⏳ Saving...'; }

    try {
      const payload = {
        workOrderId: activeWO.work_order_id,
        seniorId: activeWO.senior_id,
        visitType: activeWO.type,
        durationMinutes: document.getElementById('cvr-duration')?.value || '',
        activityEngaged: document.getElementById('cvr-activity')?.value.trim() || '',
        moodObserved: document.getElementById('cvr-mood')?.value || 'Stable',
        prolongedLowMoodFlag: document.getElementById('cvr-prolonged-low-mood')?.checked || false,
        dailyStatusNotes: document.getElementById('cvr-daily-status')?.value.trim() || '',
        medicationScheduleChecked: document.getElementById('cvr-med-checked')?.checked || false,
        doctorAppointmentStatus: document.getElementById('cvr-doctor-appt')?.value.trim() || '',
        familyCoordinationNotes: document.getElementById('cvr-family-coord')?.value.trim() || '',
        previousIssueFollowup: document.getElementById('cvr-followup')?.value.trim() || '',
        summaryNotes: document.getElementById('cvr-summary')?.value.trim() || ''
      };

      const res = await callApi('saveCareVisitReport', payload);
      isReportSavedForActiveWO = true;

      alert('✓ Visit Report Saved!' + (res.escalated ? ' ⚠️ Escalated to mental health professional for review.' : ''));
      e.target.reset();
    } catch (err) {
      alert('Failed to save report: ' + err.message);
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '💾 Save Visit Report'; }
    }
  });
}

// -------------------------------------------------------------
// START / END VISIT OTP FLOWS
// -------------------------------------------------------------
function setupStartVisitFlow() {
  document.getElementById('btn-verify-start')?.addEventListener('click', async () => {
    const code = document.getElementById('input-start-code')?.value.trim().replace(/\D/g, '');
    if (!code || code.length !== 6) return alert('Please enter a valid 6-digit numeric Start Code.');

    try {
      const geo = await getDeviceLocation();
      const res = await callApi('verifyStartCode', { workOrderId: activeWO.work_order_id, code, geo });
      if (res.success) {
        activeWO.status = 'IN_PROGRESS';
        hide('start-visit-overlay');
        await openCockpit(activeWO);
        await loadWorkOrders(currentProfile.companion_id || currentProfile.userId);
      } else {
        alert(res.error || 'Invalid Start Code.');
      }
    } catch (err) {
      alert('Verification error: ' + err.message);
    }
  });
}

function setupEndVisitFlow() {
  document.getElementById('btn-verify-end')?.addEventListener('click', async () => {
    if (!isReportSavedForActiveWO) {
      alert('⚠️ Please save the Visit Report before concluding the visit.');
      return;
    }

    const code = document.getElementById('input-end-code')?.value.trim().replace(/\D/g, '');
    if (!code || code.length !== 6) return alert('Please enter a valid 6-digit numeric End Code.');

    try {
      const res = await callApi('verifyEndCode', { workOrderId: activeWO.work_order_id, code });
      if (res.success) {
        stopLiveTimer();
        alert('✅ Visit Completed & Closed Successfully.');
        hide('end-visit-overlay');
        hide('cockpit-overlay');
        activeWO = null;
        isReportSavedForActiveWO = false;
        await loadWorkOrders(currentProfile.companion_id || currentProfile.userId);
      } else {
        alert(res.error || 'Invalid End Code.');
      }
    } catch (err) {
      alert('Completion error: ' + err.message);
    }
  });
}

function setupCockpitActions() {
  document.getElementById('btn-open-end-code')?.addEventListener('click', () => {
    if (!isReportSavedForActiveWO) {
      alert('⚠️ Please save the Visit Report first before concluding.');
      return;
    }
    const input = document.getElementById('input-end-code');
    if (input) input.value = '';
    show('end-visit-overlay');
  });
}

// -------------------------------------------------------------
// CANCEL BOOKING
// -------------------------------------------------------------
window.handleCancelBooking = async function () {
  const reasonSelect = document.getElementById('cancel-reason-dropdown');
  const reason = reasonSelect ? reasonSelect.value : '';
  if (!reason) return alert('Please select a cancellation reason.');
  if (!activeWO) return;
  if (!confirm('Are you sure you want to cancel this visit?')) return;

  try {
    await callApi('requestCancellation', { workOrderId: activeWO.work_order_id, reason });
    alert('Visit cancelled.');
    stopLiveTimer();
    hide('cockpit-overlay');
    activeWO = null;
    await loadWorkOrders(currentProfile.companion_id || currentProfile.userId);
  } catch (err) {
    alert('Cancellation error: ' + err.message);
  }
};

// -------------------------------------------------------------
// SOS HANDLERS
// -------------------------------------------------------------
function setupSosHandlers() {
  document.getElementById('btn-sos-trigger')?.addEventListener('click', () => show('sos-modal'));
  document.getElementById('btn-cancel-sos')?.addEventListener('click', () => hide('sos-modal'));
  document.getElementById('btn-confirm-sos')?.addEventListener('click', async () => {
    const geo = await getDeviceLocation();
    try {
      await callApi('createDoctorReviewRequest', {
        seniorId: activeWO?.senior_id || 'UNKNOWN',
        workOrderId: activeWO?.work_order_id || '',
        reason: `🚨 CARE VISIT SOS. Location: ${geo ? geo.lat + ',' + geo.lng : 'Unknown'}`,
        priority: 'EMERGENCY'
      });
      alert('🚨 Emergency Alert Sent! Doctor & Admin notified.');
    } catch (err) {
      alert('SOS error: ' + err.message);
    } finally {
      hide('sos-modal');
    }
  });
}

// -------------------------------------------------------------
// MODAL CLOSE BUTTONS
// -------------------------------------------------------------
function setupModalCloseButtons() {
  document.getElementById('btn-close-start-sheet')?.addEventListener('click', () => hide('start-visit-overlay'));
  document.getElementById('btn-close-cockpit')?.addEventListener('click', () => { stopLiveTimer(); hide('cockpit-overlay'); });
  document.getElementById('btn-close-end-sheet')?.addEventListener('click', () => hide('end-visit-overlay'));
}

init();
