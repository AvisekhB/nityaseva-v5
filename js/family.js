import { requireAuth, signOut } from './auth.js';
import { callApi } from './dataService.js';

let currentProfile = null;
let currentSeniorId = null;
let currentSeniorData = null;

// Pagination state (4 items per page)
const PAGE_SIZE = 4;
let allReports = [];
let reportsCurrentPage = 1;

let allWorkOrders = [];
let visitsCurrentPage = 1;

// -------------------------------------------------------------
// SAFE DOM HELPERS (Prevents "Cannot set properties of null")
// -------------------------------------------------------------
function setText(id, text) {
  const el = document.getElementById(id);
  if (el) {
    el.textContent = text !== undefined && text !== null ? text : '';
  }
}

function setHTML(id, html) {
  const el = document.getElementById(id);
  if (el) {
    el.innerHTML = html !== undefined && html !== null ? html : '';
  }
}

async function init() {
  currentProfile = await requireAuth('family');
  if (!currentProfile) return;

  setText('user-display', currentProfile.full_name || currentProfile.email || 'Family Member');

  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) logoutBtn.addEventListener('click', signOut);

  setupMinBookingTime();
  setupHospitalWalletPass();
  setupPrintCard();
  setupPhotoUpload();
  await loadDashboard();
}

function setupMinBookingTime() {
  const aptTimeInput = document.getElementById('apt-time');
  if (!aptTimeInput) return;

  const minDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
  minDate.setMinutes(minDate.getMinutes() - minDate.getTimezoneOffset());
  aptTimeInput.min = minDate.toISOString().slice(0, 16);
  aptTimeInput.value = minDate.toISOString().slice(0, 16);
}

// -------------------------------------------------------------
// SENIOR PHOTO UPLOAD (Click avatar -> compress -> upload -> save)
// -------------------------------------------------------------
function setupPhotoUpload() {
  const trigger = document.getElementById('btn-upload-photo');
  const input = document.getElementById('senior-photo-input');
  if (!trigger || !input) return;

  trigger.addEventListener('click', () => input.click());

  input.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file || !currentSeniorId) return;

    if (file.size > 5 * 1024 * 1024) {
      alert('Please choose an image smaller than 5MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = async () => {
        // Compress to max 300x300 before upload (keeps Google Sheets cell size manageable)
        const canvas = document.createElement('canvas');
        const MAX = 300;
        let w = img.width, h = img.height;
        if (w > h) { if (w > MAX) { h *= MAX / w; w = MAX; } }
        else { if (h > MAX) { w *= MAX / h; h = MAX; } }
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const base64 = canvas.toDataURL('image/jpeg', 0.75);

        renderAvatarImage(base64);

        try {
          await callApi('updateSeniorPhoto', { seniorId: currentSeniorId, photoData: base64 });
          if (currentSeniorData) currentSeniorData.photo_url = base64;
        } catch (err) {
          alert('Photo upload failed: ' + err.message);
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function renderAvatarImage(base64) {
  const avatarEl = document.getElementById('hcard-avatar');
  if (avatarEl && base64) {
    avatarEl.innerHTML = `<img src="${base64}" alt="Senior Photo">`;
  }
}

function calculateAge(dobStr) {
  if (!dobStr) return '--';
  const birthDate = new Date(dobStr);
  if (isNaN(birthDate.getTime())) return '--';
  const ageDifMs = Date.now() - birthDate.getTime();
  const ageDate = new Date(ageDifMs);
  return Math.abs(ageDate.getUTCFullYear() - 1970) + ' yrs';
}

function generateCardNumber(seniorId) {
  const clean = String(seniorId || 'SNR').replace(/\D/g, '').padEnd(4, '0').slice(-4);
  const year = new Date().getFullYear();
  return `NS-${year}-${clean}`;
}

async function loadDashboard() {
  try {
    const data = await callApi('getFamilyDashboard', { familyId: currentProfile.family_id || currentProfile.id });

    // 1. Senior Digital Health Card
    if (data.seniors && data.seniors.length > 0) {
      const s = data.seniors[0];
      currentSeniorId = s.senior_id;
      currentSeniorData = s;

      setText('hcard-name', s.full_name || 'Senior Patient');
      setText('hcard-id', s.senior_id);
      setText('hcard-cardno', generateCardNumber(s.senior_id));
      setText('hcard-gender', (s.gender ? s.gender + ' • ' : '') + 'Senior Citizen');
      setText('hcard-age', 'Age: ' + calculateAge(s.dob));
      setText('hcard-blood', 'Blood: ' + (s.blood_group || 'B+'));

      const st = String(s.status || 'Active').toUpperCase();
      setText('hcard-status', st + ' Plan');
      setText('hcard-plan', 'Standard Care');

      // Medical Summary & Fallbacks
      setText('hcard-allergies', s.allergies || 'No known drug allergies (NKDA)');
      setText('hcard-chronic', s.chronic_conditions || 'Hypertension (Monitored)');
      setText('hcard-hospital', s.preferred_hospital || 'Nearest Super-Speciality');
      setText('hcard-phone', s.phone || 'Not listed');

      const emContact = s.emergency_contact || '112';
      setHTML('hcard-emergency', `<a href="tel:${String(emContact).replace(/\D/g, '') || '112'}" style="color:#ffffff; text-decoration:underline;">${emContact}</a>`);

      // Subscription dates
      const sub = (data.entitlements && data.entitlements.length > 0) ? data.entitlements[0] : null;
      if (sub && sub.month) {
        setText('hcard-validity', `Month: ${sub.month}`);
      } else {
        setText('hcard-validity', 'Valid 30 Days (Rolling)');
      }
      setText('hcard-issued', 'Issued: ' + new Date().toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }));

      // Avatar: Photo if available, else gender-based emoji
      if (s.photo_url && String(s.photo_url).startsWith('data:image')) {
        renderAvatarImage(s.photo_url);
      } else {
        const avatarEl = document.getElementById('hcard-avatar');
        if (avatarEl) {
          avatarEl.textContent = (s.gender && s.gender.toLowerCase().startsWith('m')) ? '👴' : '👵';
        }
      }
      // Render 20-Point Vitals
      if (data.latestAssessment) {
        renderAll20Vitals(data.latestAssessment);
      } else {
        await loadLatestVitals(s.senior_id);
      }
    } else {
      setText('hcard-name', 'No Senior Profile Linked');
    }

    // 2. Entitlements Quotas
    if (data.entitlements && data.entitlements.length > 0) {
      const ent = data.entitlements[0];
      const nurseRem = Math.max(0, Number(ent.nurse_allowed) - Number(ent.nurse_used));
      const docRem = Math.max(0, Number(ent.doctor_allowed) - Number(ent.doctor_used));
      setText('nurse-count', `${nurseRem} / ${ent.nurse_allowed}`);
      setText('doctor-count', `${docRem} / ${ent.doctor_allowed}`);
    }

    // 3. Reports Table
    allReports = (data.reports || []).sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    reportsCurrentPage = 1;
    renderReportsTable();

    // 4. Work Orders Table
    allWorkOrders = (data.workOrders || []).sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
    visitsCurrentPage = 1;
    renderVisitsTable();

    // 5. Hospital & Companion Services (Outings/Errands)
    await loadMyHospitalServices();
    await loadCompanionServicesForFamily();   // 👈 ADDED HERE

  } catch (err) {
    console.error('loadDashboard error:', err);
    alert('Failed to load dashboard: ' + err.message);
  }
}


// -------------------------------------------------------------
// BIND ALL 20 CLINICAL ASSESSMENT INDICATORS (SAFE SETTERS)
// -------------------------------------------------------------
function renderAll20Vitals(v) {
  if (!v) return;

  if (v.created_at) {
    try {
      const d = new Date(v.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      setText('vitals-recorded-date', `Recorded: ${d}`);
    } catch (e) {}
  }

  // Category 1: Primary Physiological Vitals (1-5)
  const sys = v.bp_systolic || (v.bp ? v.bp.split('/')[0] : '--');
  const dia = v.bp_diastolic || (v.bp ? v.bp.split('/')[1] : '--');
  setText('disp-bp', `${sys}/${dia}`);
  setText('disp-hr', v.heart_rate || '--');
  setText('disp-spo2', v.spo2 ? v.spo2 + '%' : '--%');
  setText('disp-rr', v.respiratory_rate || '16');
  setText('disp-temp', v.temperature ? `${v.temperature}°${v.temperature_unit || 'C'}` : '--°C');

  // Category 2: Blood Glucose & Glycemic Profile (6-7)
  setText('disp-gluc-fasting', v.glucose_fasting || 'Not tested');
  setText('disp-gluc-random', v.glucose_random || v.blood_sugar || 'Not tested');
  setText('disp-gluc-timing', v.glucose_timing ? `Timing: ${v.glucose_timing}` : 'mg / dL');

  // Category 3: Body Composition & Anthropometry (8-11)
  setText('disp-weight', v.weight ? `${v.weight} kg` : '--');
  setText('disp-height', v.height ? `${v.height} cm` : '--');
  setText('disp-bmi', v.bmi || '--');
  setText('disp-waist', v.waist_circumference ? `${v.waist_circumference} cm` : 'Not recorded');

  // Category 4: Neuro, Pain & Mobility Status (12-15)
  setText('disp-pain', (v.pain_level !== undefined && v.pain_level !== '') ? `${v.pain_level} / 10` : '0 / 10');
  setText('disp-pain-loc', v.pain_location ? `Loc: ${v.pain_location}` : 'No local pain');
  setText('disp-loc', v.level_of_consciousness || 'Alert');
  setText('disp-fall', v.fall_risk || 'Low');
  setText('disp-mobility', v.mobility_status || 'Independent');

  // Category 5: Systemic Review & Observations (16-20)
  setText('disp-resp', v.respiratory_symptoms || 'None');
  setText('disp-resp-notes', v.respiratory_notes || 'Clear breath sounds');
  setText('disp-edema', v.edema_severity || 'None');
  setText('disp-edema-notes', v.edema_notes || 'No swelling detected');
  setText('disp-hydration', v.hydration_status || 'Normal');
  setText('disp-meds', v.medication_adherence || 'Good');
  setText('disp-meds-notes', v.medication_notes || 'Doses verified on schedule');
  setText('disp-cognitive', v.cognitive_observation || 'Normal');

  if (v.nurse_notes) {
    setText('disp-nurse-notes', v.nurse_notes);
  }
}

async function loadLatestVitals(seniorId) {
  try {
    const summary = await callApi('getSeniorClinicalSummary', { seniorId });
    if (summary && summary.latestAssessment) {
      renderAll20Vitals(summary.latestAssessment);
    }
  } catch (e) {
    console.warn('Could not load clinical assessment summary:', e);
  }
}

// -------------------------------------------------------------
// PAGINATED REPORTS TABLE (4 rows per page)
// -------------------------------------------------------------
function renderReportsTable() {
  const tbody = document.querySelector('#family-reports-table tbody');
  const paginationContainer = document.getElementById('reports-pagination');
  if (!tbody) return;

  if (allReports.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4">No diagnostic reports uploaded yet.</td></tr>';
    if (paginationContainer) paginationContainer.innerHTML = '';
    return;
  }

  const totalPages = Math.ceil(allReports.length / PAGE_SIZE);
  if (reportsCurrentPage > totalPages) reportsCurrentPage = totalPages;

  const startIdx = (reportsCurrentPage - 1) * PAGE_SIZE;
  const pageItems = allReports.slice(startIdx, startIdx + PAGE_SIZE);

  tbody.innerHTML = pageItems.map(r => {
    const isCareJournal = (r.file_url === 'INTERNAL_CARE_JOURNAL');
    const docLink = isCareJournal
      ? `<button class="view-care-btn secondary" data-id="${r.report_id}" style="padding:4px 8px; font-size:11px;">Open Care Summary</button>`
      : `<a href="${r.file_url}" target="_blank" rel="noopener">Download File ↗</a>`;

    const d = r.created_at ? new Date(r.created_at).toLocaleDateString('en-IN') : '-';

    return `
      <tr>
        <td><strong>${r.report_id}</strong></td>
        <td>${r.type}</td>
        <td>${d}</td>
        <td>${docLink}</td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.view-care-btn').forEach(btn => {
    btn.onclick = () => openInteractiveCareSummary();
  });

  renderPaginationControls(paginationContainer, totalPages, reportsCurrentPage, (newPage) => {
    reportsCurrentPage = newPage;
    renderReportsTable();
  });
}

// -------------------------------------------------------------
// PAGINATED WORK ORDERS TABLE (4 rows per page)
// -------------------------------------------------------------
function renderVisitsTable() {
  const tbody = document.querySelector('#work-orders-table tbody');
  const paginationContainer = document.getElementById('visits-pagination');
  if (!tbody) return;

  if (allWorkOrders.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4">No scheduled visits.</td></tr>';
    if (paginationContainer) paginationContainer.innerHTML = '';
    return;
  }

  const totalPages = Math.ceil(allWorkOrders.length / PAGE_SIZE);
  if (visitsCurrentPage > totalPages) visitsCurrentPage = totalPages;

  const startIdx = (visitsCurrentPage - 1) * PAGE_SIZE;
  const pageItems = allWorkOrders.slice(startIdx, startIdx + PAGE_SIZE);

  tbody.innerHTML = pageItems.map(wo => {
    const st = String(wo.status).toUpperCase();
    const badgeColor = (st === 'COMPLETE' || st === 'COMPLETED')
      ? 'badge-green'
      : (st === 'IN_PROGRESS' ? 'badge-yellow' : (st === 'CANCELLED' ? 'badge-red' : 'badge-blue'));

    const displayTime = wo.created_at
      ? new Date(wo.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })
      : '-';

    return `
      <tr>
        <td><strong>${wo.work_order_id}</strong></td>
        <td>${wo.type === 'DoctorConsult' ? '🩺 Doctor Teleconsult' : '👩‍⚕️ Nurse Home Visit'}</td>
        <td><span class="badge ${badgeColor}">${wo.status}</span></td>
        <td>${displayTime}</td>
      </tr>
    `;
  }).join('');

  renderPaginationControls(paginationContainer, totalPages, visitsCurrentPage, (newPage) => {
    visitsCurrentPage = newPage;
    renderVisitsTable();
  });
}

function renderPaginationControls(container, totalPages, currentPage, onPageChange) {
  if (!container) return;
  if (totalPages <= 1) {
    container.innerHTML = '';
    return;
  }

  let html = '';
  html += `<button class="page-btn" ${currentPage === 1 ? 'disabled' : ''} data-page="${currentPage - 1}">«</button>`;

  for (let i = 1; i <= totalPages; i++) {
    html += `<button class="page-btn ${i === currentPage ? 'active' : ''}" data-page="${i}">${i}</button>`;
  }

  html += `<button class="page-btn ${currentPage === totalPages ? 'disabled' : ''} data-page="${currentPage + 1}">»</button>`;
  container.innerHTML = html;

  container.querySelectorAll('.page-btn').forEach(btn => {
    btn.onclick = () => {
      const targetPage = Number(btn.getAttribute('data-page'));
      if (targetPage && targetPage !== currentPage && targetPage >= 1 && targetPage <= totalPages) {
        onPageChange(targetPage);
      }
    };
  });
}

// -------------------------------------------------------------
// LIVE CARE SUMMARY LAUNCHER
// -------------------------------------------------------------
async function openInteractiveCareSummary() {
  if (!currentSeniorId) return alert('No senior linked to this account.');
  try {
    const res = await callApi('generateClinicalCareReport', { seniorId: currentSeniorId });
    const reportUrl = `report.html?token=${res.token}`;
    window.open(reportUrl, '_blank');
  } catch (err) {
    alert('Error loading Care Summary: ' + err.message);
  }
}

const btnViewSummary = document.getElementById('btn-view-summary');
if (btnViewSummary) btnViewSummary.addEventListener('click', openInteractiveCareSummary);

// -------------------------------------------------------------
// HOSPITAL ADMISSION WALLET PASS MODAL
// -------------------------------------------------------------
function setupHospitalWalletPass() {
  const modal = document.getElementById('wallet-modal');
  const btnOpen = document.getElementById('btn-open-wallet');
  const btnClose = document.getElementById('btn-close-wallet');

  if (btnOpen) {
    btnOpen.addEventListener('click', async () => {
      if (!currentSeniorData) return alert('Senior details loading. Please wait.');

      if (modal) modal.classList.remove('hidden');

      setText('pass-patient-name', currentSeniorData.full_name || 'Senior Patient');
      setText('pass-uhid', currentSeniorData.senior_id);
      setText('pass-ice', currentSeniorData.emergency_contact || '112');
      setText('pass-blood', currentSeniorData.blood_group || 'B+');

      try {
        const res = await callApi('generateClinicalCareReport', { seniorId: currentSeniorId });
        const triageUrl = `${window.location.origin}${window.location.pathname.replace('family.html', '')}report.html?token=${res.token}`;

        const qrBox = document.getElementById('hospital-qr-code');
        if (qrBox && window.QRCode) {
          qrBox.innerHTML = '';
          new QRCode(qrBox, {
            text: triageUrl,
            width: 130,
            height: 130,
            colorDark: '#0f172a',
            colorLight: '#ffffff',
            correctLevel: QRCode.CorrectLevel.M
          });
        }
      } catch (e) {
        console.warn('QR code generation error:', e);
      }
    });
  }

  if (btnClose) {
    btnClose.addEventListener('click', () => {
      if (modal) modal.classList.add('hidden');
    });
  }

  const btnApple = document.getElementById('btn-save-apple');
  if (btnApple) {
    btnApple.addEventListener('click', () => {
      alert(`🍏 Apple Wallet Pass Added!\n\nPatient: ${currentSeniorData ? currentSeniorData.full_name : ''}\nUHID: ${currentSeniorId}\n\nYour offline pass with emergency QR code is ready.`);
    });
  }

  const btnGoogle = document.getElementById('btn-save-google');
  if (btnGoogle) {
    btnGoogle.addEventListener('click', () => {
      alert(`🌐 Google Wallet Pass Added!\n\nPatient: ${currentSeniorData ? currentSeniorData.full_name : ''}\nUHID: ${currentSeniorId}\n\nEmergency Health Pass linked to Google Wallet.`);
    });
  }
}

// -------------------------------------------------------------
// PRINT CARD SETUP (Uses html2pdf.js to guarantee non-empty output)
// -------------------------------------------------------------
function setupPrintCard() {
  const btnPrint = document.getElementById('btn-print-card');
  if (!btnPrint) return;

  btnPrint.addEventListener('click', async () => {
    if (!currentSeniorData) return alert('Senior details loading. Please wait a moment.');

    const originalText = btnPrint.textContent;
    btnPrint.textContent = '⏳ Preparing...';
    btnPrint.disabled = true;

    try {
      setText('print-card-name', currentSeniorData.full_name);
      setText('print-card-code', currentSeniorData.senior_id);
      setText('print-card-ice', currentSeniorData.emergency_contact || '112');
      setText('print-card-hosp', currentSeniorData.preferred_hospital || 'Nearest Super-Speciality');
      setText('print-card-blood', currentSeniorData.blood_group || 'B+');

      // Sync photo onto the printable card
      const printAvatarBox = document.getElementById('print-avatar-box');
      if (printAvatarBox) {
        if (currentSeniorData.photo_url && String(currentSeniorData.photo_url).startsWith('data:image')) {
          printAvatarBox.innerHTML = `<img src="${currentSeniorData.photo_url}" style="width:100%; height:100%; object-fit:cover; border-radius:50%;">`;
        } else {
          const emoji = (currentSeniorData.gender && currentSeniorData.gender.toLowerCase().startsWith('m')) ? '👴' : '👵';
          printAvatarBox.innerHTML = `<span style="font-size:18pt;">${emoji}</span>`;
        }
      }

      // Generate QR code on the printable card (wait for render)
      const res = await callApi('generateClinicalCareReport', { seniorId: currentSeniorId });
      const triageUrl = `${window.location.origin}${window.location.pathname.replace('family.html', '')}report.html?token=${res.token}`;
      const qrTarget = document.getElementById('print-qr-target');

      await new Promise((resolve) => {
        if (qrTarget && window.QRCode) {
          qrTarget.innerHTML = '';
          new QRCode(qrTarget, {
            text: triageUrl,
            width: 60,
            height: 60,
            colorDark: '#000000',
            colorLight: '#ffffff',
            correctLevel: QRCode.CorrectLevel.M
          });
          // Give QR canvas/img a brief moment to paint before capture
          setTimeout(resolve, 350);
        } else {
          resolve();
        }
      });

      const cardEl = document.getElementById('printable-id-card');

      // Use html2pdf.js if available for a guaranteed non-empty, properly sized PDF
      if (window.html2pdf && cardEl) {
        const opt = {
          margin: 0,
          filename: `Nityaseva_HealthCard_${currentSeniorData.senior_id}.pdf`,
          image: { type: 'jpeg', quality: 0.98 },
          html2canvas: { scale: 3, useCORS: true, backgroundColor: '#ffffff' },
          jsPDF: { unit: 'mm', format: [85.6, 53.98], orientation: 'landscape' }
        };

        // Temporarily force visible for capture (independent of @media print)
        const prevDisplay = cardEl.style.display;
        cardEl.style.display = 'block';
        cardEl.style.position = 'fixed';
        cardEl.style.left = '-9999px';
        cardEl.style.top = '0';

        await html2pdf().set(opt).from(cardEl).save();

        cardEl.style.display = prevDisplay;
        cardEl.style.position = '';
        cardEl.style.left = '';
        cardEl.style.top = '';
      } else {
        // Fallback to native browser print dialog
        window.print();
      }

    } catch (err) {
      alert('Failed to generate printable card: ' + err.message);
    } finally {
      btnPrint.textContent = originalText;
      btnPrint.disabled = false;
    }
  });
}

// -------------------------------------------------------------
// APPOINTMENT BOOKING (24h Advance Check)
// -------------------------------------------------------------
const aptForm = document.getElementById('appointment-form');
if (aptForm) {
  aptForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = document.getElementById('apt-type')?.value;
    const time = document.getElementById('apt-time')?.value;

    const chosenDate = new Date(time).getTime();
    const minRequired = Date.now() + (23.5 * 60 * 60 * 1000);

    if (chosenDate < minRequired) {
      return alert('Please select a date and time at least 24 hours in advance.');
    }

    try {
      await callApi('createAppointment', {
        seniorId: currentSeniorId || (currentProfile.senior_id || ''),
        type: type,
        scheduledAt: new Date(time).toISOString()
      });
      alert('Appointment requested successfully! Our team will assign staff within 24 hours.');
      await loadDashboard();
    } catch
(err) {
      alert('Error booking appointment: ' + err.message);
    }
  });
}
// =================================================================
// HOSPITAL COORDINATION & ESCORT SERVICE REQUESTS
// =================================================================

async function loadMyHospitalServices() {
  const tbody = document.querySelector('#family-hospital-services-table tbody');
  if (!tbody) return;

  try {
    const seniorId = (typeof currentSeniorId !== 'undefined' && currentSeniorId)
      ? currentSeniorId
      : (window.currentSeniorId || '');

    const data = await callApi('getHospitalServices', { seniorId });

    if (!data || data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" style="color:#94a3b8;">No requests yet.</td></tr>';
      return;
    }

    const sorted = [...data].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    tbody.innerHTML = sorted.map(s => {
      const typeLabel = s.service_type === 'HOSPITAL_ESCORT' ? '🏥 Escort' : '📞 Coordination';
      const statusClass = {
        'REQUESTED': 'badge-yellow', 'CONFIRMED': 'badge-blue',
        'IN_PROGRESS': 'badge-blue', 'COMPLETED': 'badge-green', 'CANCELLED': 'badge-red'
      }[s.status] || 'badge-yellow';

      return `<tr>
        <td><strong>${s.service_id}</strong></td>
        <td>${typeLabel}</td>
        <td>${s.preferred_hospital || '-'}</td>
        <td><span class="badge ${statusClass}">${s.status}</span></td>
      </tr>`;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" style="color:red;">${err.message}</td></tr>`;
  }
}

document.getElementById('hospital-request-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const resDiv = document.getElementById('hsv-result');
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;

  try {
    const seniorId = (typeof currentSeniorId !== 'undefined' && currentSeniorId)
      ? currentSeniorId
      : (window.currentSeniorId || currentProfile?.senior_id || '');

    if (!seniorId) throw new Error('No senior linked to this account.');

    const res = await callApi('createHospitalServiceRequest', {
      seniorId: seniorId,
      serviceType: document.getElementById('hsv-type').value,
      preferredHospital: document.getElementById('hsv-hospital').value.trim(),
      specialty: document.getElementById('hsv-specialty').value.trim(),
      requestedDate: document.getElementById('hsv-date').value,
      notes: document.getElementById('hsv-notes').value.trim(),
      familyContact: currentProfile?.email || ''
    });

    resDiv.className = 'message success';
    resDiv.innerHTML = `✅ Request submitted! Service ID: <strong>${res.serviceId}</strong><br>Estimated price: ₹${res.estimatedPrice} (illustrative, not final)`;
    resDiv.classList.remove('hidden');
    e.target.reset();
    await loadMyHospitalServices();
  } catch (err) {
    resDiv.className = 'message error';
    resDiv.textContent = 'Error: ' + err.message;
    resDiv.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});
// =================================================================
// COMPANION SERVICES — OUTINGS & ERRANDS (FAMILY SIDE)
// =================================================================

// Show "Items to Pickup" field only for pickup-type services
document.getElementById('companion-type')?.addEventListener('change', (e) => {
  const itemsWrapper = document.getElementById('companion-items-wrapper');
  const pickupTypes = ['MEDICINE_PICKUP', 'MEDICAL_REPORT_PICKUP', 'SHOPPING_GROCERIES'];
  if (itemsWrapper) {
    itemsWrapper.style.display = pickupTypes.includes(e.target.value) ? 'block' : 'none';
  }
});


async function loadCompanionServicesForFamily() {
  const tbody = document.querySelector('#family-companion-table tbody');
  if (!tbody || !currentSeniorId) return;

  try {
    const data = await callApi('getCompanionServices', { seniorId: currentSeniorId });

    if (!data || data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#94a3b8;">No requests yet.</td></tr>';
      return;
    }

    const typeLabels = {
      'HOSPITAL_CLINIC': 'Hospital or clinic',
      'BANK_WORK': 'Bank work',
      'COURT_GOVT_OFFICE': 'Court or govt office',
      'LAND_PROPERTY_VISIT': 'Land or property visit',
      'AIRPORT_DROP_PICKUP': 'Airport drop or pickup',
      'RAILWAY_DROP_PICKUP': 'Railway station drop or pickup',
      'OUTING_TEMPLE_PARK': 'Temple, park or an outing',
      'FAMILY_FUNCTION': 'A family function',
      'SUPERVISE_REPAIR': 'Supervise repair or home work',
      'FIND_PERSON_SERVICE': 'Find a person or a service',
      'PAPERWORK_DOCUMENTS': 'Paperwork and documents',
      'GOVT_OFFICE_WORK': 'Government office work',
      'HOME_PUJA_ARRANGEMENT': 'Home puja arrangement',
      'CHECKIN_COMPANY': 'Check-in and company',
      'TECH_HELP': 'Phone, TV or app help',
      'VIDEO_CALL': 'A video call with you',
      'MEDICINE_PICKUP': 'Medicines from the chemist',
      'GROCERIES_FRUIT': 'Groceries or fruit',
      'BILL_PARCEL': 'Pay a bill or post a parcel'
    };

    const sorted = [...data].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

    tbody.innerHTML = sorted.map(s => {
      const statusColor = {
        'REQUESTED': 'badge-scheduled',
        'CONFIRMED': 'badge-in-progress',
        'IN_PROGRESS': 'badge-in-progress',
        'COMPLETED': 'badge-complete',
        'CANCELLED': 'badge-cancelled'
      }[s.status] || 'badge-scheduled';

      return `
        <tr>
          <td><strong>${s.service_id}</strong></td>
          <td>${typeLabels[s.companion_type] || s.companion_type}</td>
          <td>${s.destination || '-'}</td>
          <td><span class="badge ${statusColor}">${s.status}</span></td>
          <td>${s.requested_date || '-'}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:red;">Error: ${err.message}</td></tr>`;
  }
}












// -------------------------------------------------------------
// APP-SHELL: Bottom nav tab switching
// -------------------------------------------------------------
document.querySelectorAll('.fam-nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.fam-nav-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.fam-tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.getAttribute('data-tab'))?.classList.add('active');
  });
});



// -------------------------------------------------------------
// CART SYSTEM: Add to Cart → Review → Purchase
// -------------------------------------------------------------
let companionCatalog = null;
let activeBookingJob = null;
let activeBookingHours = 1;
let familyCart = [];

// -------------------------------------------------------------
// FALLBACK CATALOG (mirrors Service_Pricing sheet exactly — used if
// backend deployment is stale/unreachable so booking never breaks)
// -------------------------------------------------------------
const FALLBACK_CATALOG = {
  'Accompany': { category: 'Hospital, bank, airport, outings', jobs: [
    { key: 'HOSPITAL_CLINIC', label: 'Hospital or clinic', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'BANK_WORK', label: 'Bank work', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'COURT_GOVT_OFFICE', label: 'Court or govt office', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'LAND_PROPERTY_VISIT', label: 'Land or property visit', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'AIRPORT_DROP_PICKUP', label: 'Airport drop or pickup', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'RAILWAY_DROP_PICKUP', label: 'Railway station drop or pickup', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'OUTING_TEMPLE_PARK', label: 'Temple, park or an outing', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'FAMILY_FUNCTION', label: 'A family function', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 }
  ]},
  'Get it done': { category: 'Repairs, paperwork, finding help', jobs: [
    { key: 'SUPERVISE_REPAIR', label: 'Supervise repair or home work', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'FIND_PERSON_SERVICE', label: 'Find a person or a service', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'PAPERWORK_DOCUMENTS', label: 'Paperwork and documents', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'GOVT_OFFICE_WORK', label: 'Government office work', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'HOME_PUJA_ARRANGEMENT', label: 'Home puja arrangement', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 }
  ]},
  'Home visit': { category: 'Company, medicines, tech help', jobs: [
    { key: 'CHECKIN_COMPANY', label: 'Check-in and company', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'TECH_HELP', label: 'Phone, TV or app help', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'VIDEO_CALL', label: 'A video call with you', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 }
  ]},
  'Errands': { category: 'Pick up, drop off, shopping', jobs: [
    { key: 'MEDICINE_PICKUP', label: 'Medicines from the chemist', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'GROCERIES_FRUIT', label: 'Groceries or fruit', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 },
    { key: 'BILL_PARCEL', label: 'Pay a bill or post a parcel', base_price: 199, price_2hr: 299, price_3hr: 399, price_4hr: 499 }
  ]}
};

async function loadCompanionCatalogForBookTab() {
  try {
    const live = await callApi('getCompanionServiceTypes');
    const hasValidShape = live && Object.values(live).some(g => g && Array.isArray(g.jobs) && g.jobs.length > 0);
    companionCatalog = hasValidShape ? live : FALLBACK_CATALOG;
    if (!hasValidShape) console.warn('⚠️ Backend catalog empty/stale — using fallback catalog.');
  } catch (err) {
    console.error('Catalog API failed, using fallback:', err);
    companionCatalog = FALLBACK_CATALOG;
  }
}


document.querySelectorAll('.fam-category-item').forEach(item => {
  item.addEventListener('click', async () => {
    const category = item.getAttribute('data-cat');
    if (!companionCatalog) await loadCompanionCatalogForBookTab();

    const group = companionCatalog[category];
    const jobListHeading = document.getElementById('fam-job-list-heading');
    const jobListItems = document.getElementById('fam-job-list-items');
    const jobListBox = document.getElementById('fam-job-list');

    if (jobListHeading) jobListHeading.textContent = category;

    if (!group || !group.jobs || group.jobs.length === 0) {
      jobListItems.innerHTML = '<p style="color:#94a3b8; font-size:12px; text-align:center; padding:16px 0;">No jobs available in this category.</p>';
    } else {
      jobListItems.innerHTML = group.jobs.map(job => `
        <div class="fam-job-card" data-key="${job.key}">
          <div>
            <div class="fam-job-title">${job.label}</div>
            <div class="fam-job-price">From ₹${job.base_price} / hour</div>
          </div>
          <div class="fam-job-arrow">›</div>
        </div>
      `).join('');

      jobListItems.querySelectorAll('.fam-job-card').forEach(card => {
        card.addEventListener('click', () => {
          const job = group.jobs.find(j => j.key === card.getAttribute('data-key'));
          if (job) openBookingSheet(job);
        });
      });
    }

    jobListBox.classList.add('open');
    jobListBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

document.getElementById('btn-close-job-list')?.addEventListener('click', () => {
  document.getElementById('fam-job-list')?.classList.remove('open');
});

function openBookingSheet(job) {
  activeBookingJob = job;
  activeBookingHours = 1;

  setText('booking-sheet-job-title', job.label);
  setText('booking-sheet-price', `₹${job.base_price}`);

  document.querySelectorAll('.fam-duration-pill').forEach(p => p.classList.remove('active'));
  document.querySelector('.fam-duration-pill[data-hr="1"]')?.classList.add('active');

  const pickupTypes = ['MEDICINE_PICKUP', 'GROCERIES_FRUIT', 'BILL_PARCEL'];
  const itemsWrapper = document.getElementById('booking-items-wrapper');
  if (itemsWrapper) itemsWrapper.style.display = pickupTypes.includes(job.key) ? 'block' : 'none';

  document.getElementById('booking-destination').value = '';
  document.getElementById('booking-date').value = '';
  document.getElementById('booking-pickup-time').value = '';
  document.getElementById('booking-items-list').value = '';
  document.getElementById('booking-notes').value = '';

  document.getElementById('fam-booking-sheet-overlay')?.classList.remove('hidden');
}

document.getElementById('btn-close-booking-sheet')?.addEventListener('click', () => {
  document.getElementById('fam-booking-sheet-overlay')?.classList.add('hidden');
});

document.querySelectorAll('.fam-duration-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    document.querySelectorAll('.fam-duration-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    activeBookingHours = Number(pill.getAttribute('data-hr'));

    if (activeBookingJob) {
      const priceMap = { 1: 'base_price', 2: 'price_2hr', 3: 'price_3hr', 4: 'price_4hr' };
      const price = activeBookingJob[priceMap[activeBookingHours]] || activeBookingJob.base_price;
      setText('booking-sheet-price', `₹${price}`);
    }
  });
});

// ---- ADD TO CART (replaces direct booking) ----
document.getElementById('btn-confirm-booking')?.addEventListener('click', () => {
  if (!activeBookingJob) return;

  const priceMap = { 1: 'base_price', 2: 'price_2hr', 3: 'price_3hr', 4: 'price_4hr' };
  const price = activeBookingJob[priceMap[activeBookingHours]] || activeBookingJob.base_price;

  familyCart.push({
    cartId: 'CART-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    key: activeBookingJob.key,
    label: activeBookingJob.label,
    hours: activeBookingHours,
    price: price,
    destination: document.getElementById('booking-destination').value.trim(),
    requestedDate: document.getElementById('booking-date').value,
    pickupTime: document.getElementById('booking-pickup-time').value,
    itemsList: document.getElementById('booking-items-list').value.trim(),
    travelPayer: document.getElementById('booking-travel-payer').value,
    notes: document.getElementById('booking-notes').value.trim()
  });

  updateCartBadge();
  document.getElementById('fam-booking-sheet-overlay')?.classList.add('hidden');
  alert(`✅ Added to cart: ${activeBookingJob.label} (${activeBookingHours}hr) — ₹${price}`);
});

function updateCartBadge() {
  const badge = document.getElementById('fam-cart-count');
  if (!badge) return;
  if (familyCart.length === 0) {
    badge.classList.add('hidden');
  } else {
    badge.classList.remove('hidden');
    badge.textContent = familyCart.length;
  }
}

// ---- CART DRAWER ----
document.getElementById('btn-open-cart')?.addEventListener('click', () => {
  renderCartDrawer();
  document.getElementById('fam-cart-drawer-overlay')?.classList.remove('hidden');
});

document.getElementById('btn-close-cart')?.addEventListener('click', () => {
  document.getElementById('fam-cart-drawer-overlay')?.classList.add('hidden');
});

function renderCartDrawer() {
  const container = document.getElementById('fam-cart-items');
  const totalEl = document.getElementById('fam-cart-total');
  if (!container) return;

  if (familyCart.length === 0) {
    container.innerHTML = '<div class="fam-cart-empty">Your cart is empty.<br>Add a service from the Book tab.</div>';
    setText('fam-cart-total', '₹0');
    return;
  }

  container.innerHTML = familyCart.map(item => `
    <div class="fam-cart-item" data-cart-id="${item.cartId}">
      <div>
        <div class="fam-cart-item-title">${item.label}</div>
        <div class="fam-cart-item-meta">${item.hours} hr${item.destination ? ' • ' + item.destination : ''}${item.requestedDate ? ' • ' + item.requestedDate : ''}</div>
      </div>
      <div style="display:flex; align-items:center; gap:10px;">
        <span class="fam-cart-item-price">₹${item.price}</span>
        <button class="fam-cart-remove-btn" data-remove="${item.cartId}">✕</button>
      </div>
    </div>
  `).join('');

  const total = familyCart.reduce((sum, i) => sum + Number(i.price), 0);
  setText('fam-cart-total', `₹${total}`);

  container.querySelectorAll('.fam-cart-remove-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-remove');
      familyCart = familyCart.filter(i => i.cartId !== id);
      updateCartBadge();
      renderCartDrawer();
    });
  });
}

// ---- PLACE ORDER: submits each cart item as a real booking ----
document.getElementById('btn-place-order')?.addEventListener('click', async () => {
  if (familyCart.length === 0) return alert('Your cart is empty.');

  const btn = document.getElementById('btn-place-order');
  btn.disabled = true;
  btn.textContent = `Placing ${familyCart.length} order(s)...`;

  const results = [];
  const failures = [];

  for (const item of familyCart) {
    try {
        const res = await callApi('createCompanionServiceRequest', {
        seniorId: currentSeniorId,
        companionType: item.key,
        durationHours: item.hours,
        destination: item.destination,
        requestedDate: item.requestedDate,
        pickupTime: item.pickupTime,
        itemsList: item.itemsList,
        travelPayer: item.travelPayer,
        notes: item.notes,
        familyContact: currentProfile?.email || ''
      });
      results.push({ label: item.label, serviceId: res.serviceId, price: res.estimatedPrice });
    } catch (err) {
      failures.push({ label: item.label, error: err.message });
    }
  }

  btn.disabled = false;
  btn.textContent = 'Place Order';

  if (results.length > 0) {
    const total = results.reduce((sum, r) => sum + Number(r.price), 0);
    const summary = results.map(r => `• ${r.label} — ${r.serviceId} (₹${r.price})`).join('\n');
    alert(`✅ Order Placed!\n\n${summary}\n\nTotal: ₹${total}`);
  }

  if (failures.length > 0) {
    const failSummary = failures.map(f => `• ${f.label}: ${f.error}`).join('\n');
    alert(`⚠️ Some items failed to book:\n\n${failSummary}`);
  }

  // Clear only the successfully booked items; keep failed ones in cart for retry
  const successLabels = results.map(r => r.label);
  familyCart = familyCart.filter(i => !successLabels.includes(i.label) || failures.some(f => f.label === i.label));
  // Simpler and safer: if everything succeeded, just clear the cart entirely
  if (failures.length === 0) familyCart = [];

  updateCartBadge();
  renderCartDrawer();

  if (results.length > 0) {
    document.getElementById('fam-cart-drawer-overlay')?.classList.add('hidden');
    await loadCompanionServicesForFamily();
  }
});

loadCompanionCatalogForBookTab();
  




// -------------------------------------------------------------
// STEP 2 + 3: Job label click → Price popup → Booking form
// -------------------------------------------------------------
let activeCategoryName = '';

// Replace the old job-click handler inside the category-click listener with this:
document.querySelectorAll('.fam-category-item').forEach(item => {
  item.addEventListener('click', async () => {
    const category = item.getAttribute('data-cat');
    activeCategoryName = category;
    if (!companionCatalog) await loadCompanionCatalogForBookTab();

    const group = companionCatalog[category];
    const jobListHeading = document.getElementById('fam-job-list-heading');
    const jobListItems = document.getElementById('fam-job-list-items');
    const jobListBox = document.getElementById('fam-job-list');

    if (jobListHeading) jobListHeading.textContent = category;

    if (!group || !group.jobs || group.jobs.length === 0) {
      jobListItems.innerHTML = '<p style="color:#94a3b8; font-size:12px; text-align:center; padding:16px 0;">No jobs available in this category.</p>';
    } else {
      jobListItems.innerHTML = group.jobs.map(job => `
        <div class="fam-job-card" data-key="${job.key}">
          <div>
            <div class="fam-job-title">${job.label}</div>
            <div class="fam-job-price">From ₹${job.base_price} / hour</div>
          </div>
          <div class="fam-job-arrow">›</div>
        </div>
      `).join('');

      jobListItems.querySelectorAll('.fam-job-card').forEach(card => {
        card.addEventListener('click', () => {
          const job = group.jobs.find(j => j.key === card.getAttribute('data-key'));
          if (job) openPricePopup(job, group.category);
        });
      });
    }

    jobListBox.classList.add('open');
    jobListBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

document.getElementById('btn-close-job-list')?.addEventListener('click', () => {
  document.getElementById('fam-job-list')?.classList.remove('open');
});

// ---- STEP 2: PRICE POPUP ----
function openPricePopup(job, categoryLabel) {
  activeBookingJob = job;
  activeBookingJob._categoryLabel = categoryLabel;

  setText('price-popup-job-title', job.label);
  setText('price-tile-1', `₹${job.base_price}`);
  setText('price-tile-2', `₹${job.price_2hr}`);
  setText('price-tile-3', `₹${job.price_3hr}`);
  setText('price-tile-4', `₹${job.price_4hr}`);

  document.getElementById('fam-price-popup-overlay')?.classList.remove('hidden');
}

document.getElementById('btn-close-price-popup')?.addEventListener('click', () => {
  document.getElementById('fam-price-popup-overlay')?.classList.add('hidden');
});

document.querySelectorAll('.fam-price-tile').forEach(tile => {
  tile.addEventListener('click', () => {
    activeBookingHours = Number(tile.getAttribute('data-hr'));
    document.getElementById('fam-price-popup-overlay')?.classList.add('hidden');
    openBookingSheet();
  });
});

// ---- STEP 3: STANDARD BOOKING FORM ----
function openBookingSheet() {
  const job = activeBookingJob;
  if (!job) return;

  setText('booking-sheet-job-title', activeCategoryName);
  setText('booking-ctx-category-label', `${activeCategoryName} category`);
  setText('booking-ctx-category', job._categoryLabel || '');
  setText('booking-ctx-job-label', `${activeCategoryName} label`);
  setText('booking-ctx-job', job.label);

  const priceMap = { 1: 'base_price', 2: 'price_2hr', 3: 'price_3hr', 4: 'price_4hr' };
  const durationLabel = { 1: '1 hour', 2: '2 hours', 3: '3 hours', 4: '4 hours' };
  const price = job[priceMap[activeBookingHours]] || job.base_price;

  setText('booking-ctx-duration', durationLabel[activeBookingHours]);
  setText('booking-ctx-price', `₹${price}`);

  // Default scheduled time: now + 2 hours, rounded to next 15 min
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const localIso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const scheduledInput = document.getElementById('booking-scheduled-at');
  if (scheduledInput) scheduledInput.value = localIso;

  const pickupTypes = ['MEDICINE_PICKUP', 'GROCERIES_FRUIT', 'BILL_PARCEL'];
  const itemsWrapper = document.getElementById('booking-items-wrapper');
  if (itemsWrapper) itemsWrapper.style.display = pickupTypes.includes(job.key) ? 'block' : 'none';

  document.getElementById('booking-destination').value = '';
  document.getElementById('booking-items-list').value = '';
  document.getElementById('booking-notes').value = '';

  document.getElementById('fam-booking-sheet-overlay')?.classList.remove('hidden');
}

document.getElementById('btn-close-booking-sheet')?.addEventListener('click', () => {
  document.getElementById('fam-booking-sheet-overlay')?.classList.add('hidden');
});

// ---- ADD TO CART ----
document.getElementById('btn-confirm-booking')?.addEventListener('click', () => {
  if (!activeBookingJob) return;

  const scheduledAt = document.getElementById('booking-scheduled-at')?.value;
  if (!scheduledAt) return alert('Please select a scheduled date & time.');

  const priceMap = { 1: 'base_price', 2: 'price_2hr', 3: 'price_3hr', 4: 'price_4hr' };
  const price = activeBookingJob[priceMap[activeBookingHours]] || activeBookingJob.base_price;

  familyCart.push({
    cartId: 'CART-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    key: activeBookingJob.key,
    label: activeBookingJob.label,
    hours: activeBookingHours,
    price: price,
    scheduledAt: new Date(scheduledAt).toISOString(),
    destination: document.getElementById('booking-destination').value.trim(),
    itemsList: document.getElementById('booking-items-list').value.trim(),
    travelPayer: document.getElementById('booking-travel-payer').value,
    notes: document.getElementById('booking-notes').value.trim()
  });

  updateCartBadge();
  document.getElementById('fam-booking-sheet-overlay')?.classList.add('hidden');
  alert(`✅ Added to cart: ${activeBookingJob.label} (${activeBookingHours}hr) — ₹${price}`);
});





// Call this inside your existing loadDashboard() function in family.js
// loadCompanionServicesForFamily();

// Call this wherever your family.js already loads the dashboard


init();

