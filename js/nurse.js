import { requireAuth, signOut } from './auth.js';
import { callApi } from './dataService.js';

let currentProfile = null;
let currentStaffProfile = null;
let allWorkOrders = [];
let activeWO = null;
let timerInterval = null;
let visitStartTime = null;
let isVitalsSavedForActiveWO = false;
let nurseActiveTab = 'PENDING'; // 'PENDING' or 'COMPLETE'

// -------------------------------------------------------------
// SAFE DOM HELPERS
// -------------------------------------------------------------
function setText(id, text) { const el = document.getElementById(id); if (el) el.textContent = text ?? ''; }
function setHTML(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html ?? ''; }
function show(id) { document.getElementById(id)?.classList.remove('hidden'); }
function hide(id) { document.getElementById(id)?.classList.add('hidden'); }

async function init() {
  try {
    currentProfile = await requireAuth('nurse');
    if (!currentProfile) return;

    const logoutBtn = document.getElementById('btn-logout');
    if (logoutBtn) logoutBtn.addEventListener('click', signOut);

    setupNurseAvatarUpload();
    setupSosHandlers();
    setupModalCloseButtons();
    setupAssessmentBmi();
    setupStartVisitFlow();
    setupCockpitActions();
    setupAssessmentForm();
    setupDoctorOptions();
    setupEndVisitFlow();
    setupRouteTabs();

    await loadNurseWorkOrders();
    await initAttendanceWidget();
  } catch (err) {
    console.error('Nurse Portal Init Error:', err);
    setHTML('route-list-container', `<p style="color:#dc2626; text-align:center; padding:20px 0;">Failed to load: ${err.message}</p>`);
  }
}

// -------------------------------------------------------------
// ATTENDANCE WIDGET CONTROLLER
// -------------------------------------------------------------
async function getReverseGeocodedAddress_(lat, lng) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`);
    const data = await res.json();
    return data.display_name || `${lat}, ${lng}`;
  } catch (e) {
    return `${lat}, ${lng}`;
  }
}

function formatAttDateTime_(isoString) {
  if (!isoString) return '--';
  const d = new Date(isoString);
  return d.toLocaleString('sv-SE').replace(' ', ' ').slice(0, 19); // yyyy-MM-dd HH:mm:ss style
}

async function initAttendanceWidget() {
  // Wire up the globe/magnifier fetch-location buttons
  document.getElementById('btn-fetch-in-location')?.addEventListener('click', () => fetchAttendanceLocation('IN'));
  document.getElementById('btn-fetch-out-location')?.addEventListener('click', () => fetchAttendanceLocation('OUT'));

  // Wire up Start Day / End Day buttons
  document.getElementById('btn-start-day')?.addEventListener('click', () => submitAttendance('IN'));
  document.getElementById('btn-end-day')?.addEventListener('click', () => submitAttendance('OUT'));

  // Load today's existing attendance status (in case nurse already started/ended day)
  try {
    const staffId = currentProfile ? (currentProfile.staff_id || currentProfile.userId) : '';
    const status = await callApi('getTodayAttendanceStatus', { staffId });

    if (status) {
      if (status.inTime) {
        setText('att-in-location', status.inLocation || status.inAddress || '--');
        setText('att-in-time', formatAttDateTime_(status.inTime));
        const startBtn = document.getElementById('btn-start-day');
        if (startBtn) {
          startBtn.disabled = true;
          startBtn.textContent = '✓ Day Started';
          startBtn.style.opacity = '0.7';
        }
      }
      if (status.outTime) {
        setText('att-out-location', status.outLocation || status.outAddress || '--');
        setText('att-out-time', formatAttDateTime_(status.outTime));
        const endBtn = document.getElementById('btn-end-day');
        if (endBtn) {
          endBtn.disabled = true;
          endBtn.textContent = '✓ Day Ended';
          endBtn.style.opacity = '0.7';
        }
      }
    }
  } catch (err) {
    console.error('Failed to load today attendance status:', err);
  }
}

async function fetchAttendanceLocation(type) {
  const locId = type === 'IN' ? 'att-in-location' : 'att-out-location';
  const timeId = type === 'IN' ? 'att-in-time' : 'att-out-time';
  const btnId = type === 'IN' ? 'btn-fetch-in-location' : 'btn-fetch-out-location';
  const fetchBtn = document.getElementById(btnId);

  fetchBtn?.classList.add('loading');
  setText(locId, 'Fetching location...');

  const geo = await getDeviceLocation();

  fetchBtn?.classList.remove('loading');

  if (!geo) {
    setText(locId, 'Location permission denied. Please allow access.');
    return;
  }

  const address = await getReverseGeocodedAddress_(geo.lat, geo.lng);
  setText(locId, address);

  const nowIso = new Date().toISOString();
  setText(timeId, formatAttDateTime_(nowIso));

  if (type === 'IN') {
    window._attInGeo = geo;
    window._attInAddress = address;
    window._attInTime = nowIso;
    const btn = document.getElementById('btn-start-day');
    if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
  } else {
    window._attOutGeo = geo;
    window._attOutAddress = address;
    window._attOutTime = nowIso;
    const btn = document.getElementById('btn-end-day');
    if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
  }
}

async function submitAttendance(type) {
  const btnId = type === 'IN' ? 'btn-start-day' : 'btn-end-day';
  const btn = document.getElementById(btnId);
  const originalText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving...'; }

  try {
    const staffId = currentProfile ? (currentProfile.staff_id || currentProfile.userId) : '';
    const geo = type === 'IN' ? window._attInGeo : window._attOutGeo;
    const address = type === 'IN' ? window._attInAddress : window._attOutAddress;
    const ts = type === 'IN' ? window._attInTime : window._attOutTime;

    if (!geo) {
      alert('Please fetch your location first by tapping the 🔍 icon.');
      if (btn) { btn.disabled = false; btn.textContent = originalText; }
      return;
    }

    const action = type === 'IN' ? 'startDay' : 'endDay';
    await callApi(action, { staffId, geo, address, timestamp: ts });

    if (btn) btn.textContent = type === 'IN' ? '✓ Day Started' : '✓ Day Ended';
    alert(type === 'IN' ? '✅ Day started successfully!' : '✅ Day ended successfully!');
  } catch (err) {
    alert('Attendance save failed: ' + err.message);
    if (btn) { btn.disabled = false; btn.textContent = originalText; }
  }
}

// -------------------------------------------------------------
// PENDING vs COMPLETED SLICER TABS
// -------------------------------------------------------------
function setupRouteTabs() {
  const btnPending = document.getElementById('nurse-tab-pending');
  const btnComplete = document.getElementById('nurse-tab-complete');

  btnPending?.addEventListener('click', () => {
    nurseActiveTab = 'PENDING';
    btnPending.classList.add('active');
    btnComplete.classList.remove('active');
    renderRouteList();
  });

  btnComplete?.addEventListener('click', () => {
    nurseActiveTab = 'COMPLETE';
    btnComplete.classList.add('active');
    btnPending.classList.remove('active');
    renderRouteList();
  });
}

// -------------------------------------------------------------
// GPS & PHOTO UPLOAD
// -------------------------------------------------------------
async function getDeviceLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude.toFixed(6), lng: pos.coords.longitude.toFixed(6), accuracy: Math.round(pos.coords.accuracy) }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 6000 }
    );
  });
}

function setupNurseAvatarUpload() {
  const input = document.getElementById('nurse-photo-input');
  if (!input) return;

  document.querySelectorAll('#btn-nurse-avatar, .nurse-badge-avatar').forEach(trigger => {
    trigger.style.cursor = 'pointer';
    trigger.title = 'Click to upload Nurse Photo';
    trigger.onclick = () => input.click();
  });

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

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const base64 = canvas.toDataURL('image/jpeg', 0.7);

        renderNurseAvatar(base64);

        const sId = (currentStaffProfile && currentStaffProfile.staff_id) || (currentProfile && (currentProfile.staff_id || currentProfile.userId));
        if (!sId) {
          alert('Staff ID not found. Could not save photo to database.');
          return;
        }

        try {
          const res = await callApi('updateNursePhoto', { staffId: sId, photoData: base64 });
          if (res && res.success) {
            if (currentStaffProfile) currentStaffProfile.photo_url = base64;
            alert('✓ Nurse profile photo saved successfully to record!');
          }
        } catch (err) {
          console.error('Photo sync error:', err);
          alert('Photo save failed: ' + err.message);
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };
}

function renderNurseAvatar(base64) {
  if (!base64) return;
  document.querySelectorAll('#btn-nurse-avatar, .nurse-badge-avatar').forEach(el => {
    el.innerHTML = `<img src="${base64}" alt="Nurse Photo" style="width:100%; height:100%; object-fit:cover; border-radius:50%; display:block;">`;
  });
}

// -------------------------------------------------------------
// LOAD DASHBOARD
// -------------------------------------------------------------
async function loadNurseWorkOrders() {
  try {
    const staffId = currentProfile ? (currentProfile.staff_id || currentProfile.userId || '') : '';
    const data = await callApi('getNurseDashboard', { staffId: staffId });

    // 1. Populate Nurse Profile Card
    currentStaffProfile = data.staffProfile || {};
    const resolvedStaffId = currentStaffProfile.staff_id 
      || currentStaffProfile.companion_id 
      || currentStaffProfile.employee_id 
      || currentStaffProfile.id 
      || (currentProfile && (currentProfile.staff_id || currentProfile.userId)) 
      || 'STF-XXXX';

    setText('nurse-name-display', currentStaffProfile.full_name || 'Nurse');
    setText('nurse-id-display', resolvedStaffId);
    setText('nurse-name-profile', currentStaffProfile.full_name || 'Nurse');
    setText('nurse-role-profile', `Staff ID: ${resolvedStaffId}`);

    setText('n-age', currentStaffProfile.age || '--');
    setText('n-exp', currentStaffProfile.experience || '--');
    setText('n-part', currentStaffProfile.role || currentStaffProfile.partner_science || 'Nurse');
    setText('n-phone', currentStaffProfile.phone || '--');

    if (currentStaffProfile.photo_url && String(currentStaffProfile.photo_url).length > 20) {
      renderNurseAvatar(currentStaffProfile.photo_url);
    }

    // 2. Keep all work orders (including COMPLETE & CLOSE)
    allWorkOrders = (data.workOrders || []);
    renderRouteList();
  } catch (err) {
    console.error('Failed to load nurse work orders:', err);
    setHTML('route-list-container', `<p style="color:#dc2626; text-align:center;">Error: ${err.message}</p>`);
  }
}

// -------------------------------------------------------------
// RENDER ROUTE LIST WITH SEPARATE PENDING & COMPLETED TABS
// -------------------------------------------------------------
function renderRouteList() {
  const container = document.getElementById('route-list-container');
  if (!container) return;

  let filtered = [];
  if (nurseActiveTab === 'PENDING') {
    filtered = allWorkOrders.filter(w => {
      const st = String(w.status || '').toUpperCase();
      return st === 'SCHEDULED' || st === 'UNSCHEDULED' || st === 'IN_PROGRESS';
    });
  } else {
    filtered = allWorkOrders.filter(w => {
      const st = String(w.status || '').toUpperCase();
      return st === 'COMPLETE' || st === 'CLOSE';
    });
  }

  setText('route-count-badge', `${filtered.length} ${nurseActiveTab === 'PENDING' ? 'Active' : 'Completed'}`);

  if (filtered.length === 0) {
    container.innerHTML = `<p style="text-align:center; color:#94a3b8; padding:24px 0; font-size:13px;">No ${nurseActiveTab.toLowerCase()} visits found. 🎉</p>`;
    return;
  }

  const priority = { 'IN_PROGRESS': 0, 'SCHEDULED': 1, 'UNSCHEDULED': 1, 'COMPLETE': 2, 'CLOSE': 3 };
  const sorted = [...filtered].sort((a, b) => {
    const pa = priority[String(a.status).toUpperCase()] ?? 4;
    const pb = priority[String(b.status).toUpperCase()] ?? 4;
    if (pa !== pb) return pa - pb;
    return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
  });

  container.innerHTML = sorted.map(wo => {
    const st = String(wo.status || '').toUpperCase();
    const isClosed = (st === 'COMPLETE' || st === 'CLOSE');
    const badgeClass = st === 'IN_PROGRESS' ? 'badge-in_progress' : (isClosed ? 'badge-complete' : 'badge-scheduled');

    let dateLabel = '🕐 Scheduled:';
    let rawDate = wo.scheduled_at || wo.created_at;

    if (isClosed) {
      dateLabel = '🏁 Concluded:';
      rawDate = wo.end_verified_at || wo.updated_at || wo.created_at;
    }

    let displayTime = '-';
    if (rawDate) {
      try {
        displayTime = new Date(rawDate).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' });
      } catch (e) {
        displayTime = rawDate;
      }
    }

    return `
      <div class="visit-card-item" data-id="${wo.work_order_id}">
        <div class="visit-card-top">
          <span class="visit-senior-name">${wo.senior_name || wo.senior_id}</span>
          <span class="status-badge ${badgeClass}">${wo.status}</span>
        </div>
        <div class="visit-meta-row">📍 ${wo.senior_address || 'Address on file'}</div>
        <div class="visit-meta-row">📞 <a href="tel:${wo.senior_phone}">${wo.senior_phone}</a> | 🚨 ICE: ${wo.senior_emergency || '112'}</div>
        <div class="visit-meta-row" style="font-weight:700; color:${isClosed ? '#15803d' : '#0369a1'};">
          ${dateLabel} ${displayTime}
        </div>
        <div class="visit-meta-row" style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
          <span>🆔 ${wo.work_order_id}</span>
          <button class="btn-view-care-summary" data-senior="${wo.senior_id}" style="background:#2d6a4f; color:#ffffff; border:none; padding:5px 12px; border-radius:8px; font-size:11px; font-weight:700; cursor:pointer;">
            👁️ View Care Report
          </button>
        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.visit-card-item').forEach(card => {
    card.onclick = (e) => {
      if (e.target.closest('.btn-view-care-summary')) return;
      const match = allWorkOrders.find(w => w.work_order_id === card.getAttribute('data-id'));
      if (match) openVisitFlow(match);
    };
  });

  container.querySelectorAll('.btn-view-care-summary').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const seniorId = btn.getAttribute('data-senior');
      const origText = btn.textContent;
      btn.textContent = '⏳ Loading...';
      btn.disabled = true;

      try {
        const res = await callApi('generateClinicalCareReport', { seniorId: seniorId });
        window.open(`report.html?token=${res.token}`, '_blank');
      } catch (err) {
        alert('Could not open clinical care report: ' + err.message);
      } finally {
        btn.textContent = origText;
        btn.disabled = false;
      }
    };
  });
}

// -------------------------------------------------------------
// WORKFLOWS: OTP, COCKPIT, ASSESSMENT, SOS
// -------------------------------------------------------------
function openVisitFlow(wo) {
  activeWO = wo;
  const st = String(wo.status || '').toUpperCase();
  if (st === 'COMPLETE' || st === 'CLOSE') {
    alert(`✅ Visit for ${wo.senior_name || wo.senior_id} has already been completed. Use "View Care Report" to inspect vitals.`);
    return;
  }
  st === 'IN_PROGRESS' ? openCockpit(wo) : openStartVisitSheet(wo);
}

function openStartVisitSheet(wo) {
  setText('start-sheet-senior-name', wo.senior_name || wo.senior_id);
  setText('start-sheet-contact-info', `Sent to ${wo.senior_name || 'senior'}'s family (${wo.senior_phone || 'on file'}). Ask them to read you the code.`);
  const input = document.getElementById('input-start-code');
  if (input) input.value = '';
  show('start-visit-overlay');
}

function openCockpit(wo) {
  if (!activeWO || activeWO.work_order_id !== wo.work_order_id) {
    isVitalsSavedForActiveWO = false;
  }
  activeWO = wo;

setText('cockpit-senior-name', wo.senior_name || wo.senior_id);
  setText('cockpit-service-sub', `${wo.type === 'DoctorConsult' ? 'Doctor Teleconsult' : 'Home Visit'} • Today`);
  setText('family-request-notes', wo.notes || wo.care_notes || 'Routine wellness check & vitals monitoring.');

  if (wo._geo && wo._geo.lat) {
    setText('location-confirmed-text', `Lat ${wo._geo.lat}, Lng ${wo._geo.lng} (±${wo._geo.accuracy}m)`);
  } else {
    setText('location-confirmed-text', wo.senior_address || 'Address on file');
  }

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

function setupCockpitActions() {
  document.getElementById('btn-open-assessment')?.addEventListener('click', () => show('assessment-overlay'));
  document.getElementById('btn-doctor-options')?.addEventListener('click', () => show('doctor-overlay'));
  document.getElementById('btn-open-end-code')?.addEventListener('click', () => {
    if (!isVitalsSavedForActiveWO) {
      alert('⚠️ Mandatory: Submit 20-Point Vitals Assessment first.');
      show('assessment-overlay');
      return;
    }
    show('end-visit-overlay');
  });
}

function setupAssessmentForm() {
  document.getElementById('assessment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving Vitals & GPS...';
    }

    try {
      const geo = await getDeviceLocation();
      const bpSys = document.getElementById('asm-bp-sys')?.value || '';
      const bpDia = document.getElementById('asm-bp-dia')?.value || '';

      const payload = {
        senior_id: activeWO.senior_id,
        visit_id: activeWO.work_order_id,
        bp: `${bpSys}/${bpDia}`,
        bp_systolic: Number(bpSys),
        bp_diastolic: Number(bpDia),
        heart_rate: Number(document.getElementById('asm-hr')?.value || 0),
        spo2: Number(document.getElementById('asm-spo2')?.value || 0),
        respiratory_rate: Number(document.getElementById('asm-rr')?.value || 16),
        temperature: Number(document.getElementById('asm-temp')?.value || 0),
        temperature_unit: document.getElementById('asm-temp-unit')?.value || 'C',
        glucose_fasting: document.getElementById('asm-glucose-fasting')?.value ? Number(document.getElementById('asm-glucose-fasting').value) : '',
        glucose_random: document.getElementById('asm-glucose-random')?.value ? Number(document.getElementById('asm-glucose-random').value) : '',
        glucose_timing: (document.getElementById('asm-glucose-timing')?.value || '').trim(),
        weight: document.getElementById('asm-weight')?.value ? Number(document.getElementById('asm-weight').value) : '',
        height: document.getElementById('asm-height')?.value ? Number(document.getElementById('asm-height').value) : '',
        bmi: document.getElementById('asm-bmi')?.value || '',
        waist_circumference: document.getElementById('asm-waist')?.value ? Number(document.getElementById('asm-waist').value) : '',
        pain_level: Number(document.getElementById('asm-pain')?.value || 0),
        pain_location: (document.getElementById('asm-pain-location')?.value || '').trim(),
        level_of_consciousness: document.getElementById('asm-loc')?.value || 'Alert',
        fall_risk: document.getElementById('asm-fall')?.value || 'Low',
        mobility_status: document.getElementById('asm-mobility')?.value || 'Independent',
        respiratory_symptoms: document.getElementById('asm-resp-symptoms')?.value || 'None',
        respiratory_notes: (document.getElementById('asm-resp-notes')?.value || '').trim(),
        edema_severity: document.getElementById('asm-edema')?.value || 'None',
        edema_notes: (document.getElementById('asm-edema-notes')?.value || '').trim(),
        hydration_status: document.getElementById('asm-hydration')?.value || 'Normal',
        medication_adherence: document.getElementById('asm-meds')?.value || 'Good',
        medication_notes: (document.getElementById('asm-meds-notes')?.value || '').trim(),
        cognitive_observation: document.getElementById('asm-cognitive')?.value || 'Normal',
        nurse_notes: (document.getElementById('asm-notes')?.value || '').trim(),
        geo_location: geo ? `${geo.lat},${geo.lng}` : '',
        geo: geo
      };

      const res = await callApi('saveAssessment', payload);
      isVitalsSavedForActiveWO = true;
      alert('✓ 20-Point Assessment Saved!' + (res.flagged ? ' Note: Values flagged for clinical review.' : ''));
      hide('assessment-overlay');
      e.target.reset();
      const bmiOutput = document.getElementById('asm-bmi');
      if (bmiOutput) bmiOutput.value = '';
    } catch (err) {
      alert('Failed to save assessment: ' + err.message);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save 20-Point Assessment';
      }
    }
  });
}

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
        openCockpit(activeWO);
        await loadNurseWorkOrders();
      } else { alert(res.error || 'Invalid code.'); }
    } catch (err) { alert('Verification error: ' + err.message); }
  });
}

function setupEndVisitFlow() {
  document.getElementById('btn-verify-end')?.addEventListener('click', async () => {
    if (!isVitalsSavedForActiveWO) {
      alert('⚠️ Mandatory: Submit 20-Point Vitals Assessment first.');
      hide('end-visit-overlay');
      show('assessment-overlay');
      return;
    }
    const code = document.getElementById('input-end-code')?.value.replace(/\D/g, '');
    if (code.length !== 6) return alert('Enter valid 6-digit numeric End Code.');

    try {
      const res = await callApi('verifyEndCode', { workOrderId: activeWO.work_order_id, code });
      if (res.success) {
        clearInterval(timerInterval);
        alert('✅ Visit Completed & Logged Successfully');
        hide('end-visit-overlay');
        hide('cockpit-overlay');
        await loadNurseWorkOrders();
      } else {
        alert(res.error || 'End Code Verification failed');
      }
    } catch (err) { alert('Completion error: ' + err.message); }
  });
}

function setupModalCloseButtons() {
  ['start', 'cockpit', 'assessment', 'doctor', 'end', 'sos'].forEach(id => {
    const btn = document.getElementById(`btn-close-${id === 'start' ? 'start-sheet' : id === 'end' ? 'end-sheet' : id}`);
    btn?.addEventListener('click', () => hide(id + (id === 'sos' ? '-modal' : '-overlay')));
  });
}

function setupSosHandlers() {
  document.getElementById('btn-sos-trigger')?.addEventListener('click', () => show('sos-modal'));
  document.getElementById('btn-cancel-sos')?.addEventListener('click', () => hide('sos-modal'));
  document.getElementById('btn-confirm-sos')?.addEventListener('click', async () => {
    const geo = await getDeviceLocation();
    await callApi('createDoctorReviewRequest', {
      seniorId: activeWO?.senior_id || 'UNKNOWN',
      workOrderId: activeWO?.work_order_id || '',
      reason: `🚨 NURSE SOS. GPS: ${geo ? geo.lat + ',' + geo.lng : 'Unknown'}`,
      priority: 'EMERGENCY'
    });
    alert('🚨 Emergency Alert Sent to Control Room!');
    hide('sos-modal');
  });
}

function setupAssessmentBmi() {
  const weightInput = document.getElementById('asm-weight');
  const heightInput = document.getElementById('asm-height');
  const bmiOutput = document.getElementById('asm-bmi');
  if (!weightInput || !heightInput || !bmiOutput) return;

  function recalc() {
    const w = parseFloat(weightInput.value);
    const hCm = parseFloat(heightInput.value);
    if (w > 0 && hCm > 0) {
      const hM = hCm / 100;
      bmiOutput.value = (w / (hM * hM)).toFixed(1);
    } else {
      bmiOutput.value = '';
    }
  }
  weightInput.addEventListener('input', recalc);
  heightInput.addEventListener('input', recalc);
}

function setupDoctorOptions() {
  document.getElementById('btn-mark-consult')?.addEventListener('click', async () => {
    const notes = prompt('Enter brief summary of doctor consultation:');
    try {
      await callApi('markDoctorConsultDone', {
        workOrderId: activeWO.work_order_id,
        notes: notes || 'Doctor teleconsult concluded'
      });
      setText('consult-status-indicator', '✓ Consult logged successfully');
      const ind = document.getElementById('consult-status-indicator');
      if (ind) ind.style.color = '#15803d';
    } catch (err) {
      alert('Could not update consult status: ' + err.message);
    }
  });

  document.getElementById('btn-escalate-doctor')?.addEventListener('click', async () => {
    const reason = prompt('State clinical reason for urgent doctor review:');
    if (!reason) return;

    try {
      await callApi('createDoctorReviewRequest', {
        seniorId: activeWO.senior_id,
        workOrderId: activeWO.work_order_id,
        reason: reason,
        priority: 'URGENT'
      });
      alert('🚨 Clinical escalation submitted to doctor queue.');
      hide('doctor-overlay');
    } catch (err) {
      alert('Escalation error: ' + err.message);
    }
  });

  document.getElementById('btn-skip-consult-mobile')?.addEventListener('click', () => {
    hide('doctor-overlay');
  });
}




async function initAttendanceWidget_() {
  const startBtn = document.getElementById('btn-start-day');
  const endBtn = document.getElementById('btn-end-day');

  if (startBtn) startBtn.addEventListener('click', handleStartDay);
  if (endBtn) endBtn.addEventListener('click', handleEndDay);

  // Default: End Day stays disabled until Start Day is confirmed done
  if (endBtn) { endBtn.disabled = true; endBtn.style.opacity = '0.5'; }

  try {
    const status = await callApi('getTodayGeoStatus');

    if (status.started) {
      document.getElementById('att-in-location').textContent = status.start.address;
      document.getElementById('att-in-time').textContent = `${status.start.date} ${status.start.time}`;

      if (startBtn) {
        startBtn.classList.add('btn-done-blur');
        startBtn.disabled = true;
      }
      if (endBtn) {
        endBtn.disabled = false;
        endBtn.style.opacity = '1';
      }
    }

    if (status.ended) {
      document.getElementById('att-out-location').textContent = status.end.address;
      document.getElementById('att-out-time').textContent = `${status.end.date} ${status.end.time}`;

      if (endBtn) {
        endBtn.classList.add('btn-done-blur');
        endBtn.disabled = true;
      }
    }
  } catch (e) {
    console.warn('Could not load attendance status:', e);
  }
}



function getDeviceLocation_() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: pos.coords.latitude.toFixed(6),
        lng: pos.coords.longitude.toFixed(6),
        accuracy: Math.round(pos.coords.accuracy)
      }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000 }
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

async function handleStartDay() {
  const btn = document.getElementById('btn-start-day');
  btn.disabled = true;
  btn.textContent = '⏳ Fetching location...';

  const geo = await getDeviceLocation_();
  if (!geo) {
    alert('Could not get GPS location. Please enable location permission and try again.');
    btn.disabled = false;
    btn.textContent = '📅 START DAY';
    return;
  }

  const address = await reverseGeocode_(geo.lat, geo.lng);

  try {
    const res = await callApi('logGeoAttendance', {
      type: 'START',
      lat: geo.lat,
      lng: geo.lng,
      address: address
    });

    document.getElementById('att-in-location').textContent = res.address;
    document.getElementById('att-in-time').textContent = `${res.date} ${res.time}`;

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

  const geo = await getDeviceLocation_();
  if (!geo) {
    alert('Could not get GPS location. Please enable location permission and try again.');
    btn.disabled = false;
    btn.textContent = '📅 END DAY';
    return;
  }

  const address = await reverseGeocode_(geo.lat, geo.lng);

  try {
    const res = await callApi('logGeoAttendance', {
      type: 'END',
      lat: geo.lat,
      lng: geo.lng,
      address: address
    });

    document.getElementById('att-out-location').textContent = res.address;
    document.getElementById('att-out-time').textContent = `${res.date} ${res.time}`;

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

  // Restore today's state on page load/refresh
  try {
    const status = await callApi('getTodayGeoStatus');
    if (status.started) {
      document.getElementById('att-in-location').textContent = status.start.address;
      document.getElementById('att-in-time').textContent = `${status.start.date} ${status.start.time}`;
      if (startBtn) { startBtn.disabled = true; startBtn.textContent = '✅ Day Started'; }
      if (endBtn) { endBtn.disabled = false; endBtn.style.opacity = '1'; }
    }
    if (status.ended) {
      document.getElementById('att-out-location').textContent = status.end.address;
      document.getElementById('att-out-time').textContent = `${status.end.date} ${status.end.time}`;
      if (endBtn) { endBtn.disabled = true; endBtn.textContent = '✅ Day Ended'; }
    }
  } catch (e) {
    console.warn('Could not load attendance status:', e);
  }
}

initAttendanceWidget_();

init();
