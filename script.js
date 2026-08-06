/* ═══════════════════════════════════════════════════════════════
   EVENTS AT YOUR DOORSTEP — script.js
   Connects to backend at http://localhost:5000
   All features: Auth · Public Browse · Booking · Payment ·
   Manager/Owner Dashboards · Portfolio Upload · WebRTC Video
═══════════════════════════════════════════════════════════════ */

const API = 'http://localhost:5000/api';

// ── API helper — adds JWT token automatically ──────────────────
async function api(path, opts = {}) {
    const token = localStorage.getItem('ead_token');
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    try {
        const res  = await fetch(API + path, { ...opts, headers });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Request failed');
        return data;
    } catch (err) {
        if (err.message.includes('Failed to fetch'))
            throw new Error('Cannot reach server — is server.js running on port 5000?');
        throw err;
    }
}

// ══════════════════════════════════════════════════════════════
//  STATE
// ══════════════════════════════════════════════════════════════
const DEFAULT_AVAIL = { workDays:['Mon','Tue','Wed','Thu','Fri','Sat'], startTime:'16:00', endTime:'22:00', maxMeetings:4, meetingDuration:40 };

let currentUser   = null;
let activeRole    = '';
let isLogin       = false;
let managersData  = [];
let venuesData    = [];
let bookingCtx    = {};      // current booking context
let selectedSlots = [];      // selected venue slots
let selectedMeet  = null;    // selected meeting slot
let maxMeetings   = 4;
let ownerMaxBook  = 6;

// Video call
let localStream = null, screenStream = null, callInterval = null, callSeconds = 0;
let micOn = true, camOn = true;

// Lightbox
let lbPhotos = [], lbIndex = 0;

// ══════════════════════════════════════════════════════════════
//  IST CLOCK
// ══════════════════════════════════════════════════════════════
setInterval(() => {
    const el = document.getElementById('ist-clock');
    if (el) el.innerText = new Intl.DateTimeFormat('en-IN',
        { timeZone:'Asia/Kolkata', hour:'2-digit', minute:'2-digit', second:'2-digit' }
    ).format(new Date());
}, 1000);

// ══════════════════════════════════════════════════════════════
//  NAVIGATION
// ══════════════════════════════════════════════════════════════
function navigateTo(id, push = true) {
    document.querySelectorAll('.page').forEach(p => p.classList.add('hidden'));
    const page = document.getElementById(id);
    if (page) page.classList.remove('hidden');
    document.getElementById('ui-back').classList.toggle('hidden', id === 'page-landing');
    if (push) history.pushState({ page: id }, '', '#' + id);
    window.scrollTo(0, 0);
}
window.onpopstate = e => navigateTo(e.state?.page || 'page-landing', false);
function goBack() { window.history.back(); }

// ══════════════════════════════════════════════════════════════
//  AUTH
// ══════════════════════════════════════════════════════════════
function selectRole(role) {
    activeRole = role;
    const labels = { client:'Client Portal', manager:'Manager Portal', owner:'Venue Owner Portal' };
    document.getElementById('auth-role-display').textContent = labels[role];
    isLogin = false;
    document.getElementById('auth-title').innerText = 'Create Account';
    document.getElementById('signup-fields').classList.remove('hidden');
    document.getElementById('forgot-link').classList.add('hidden');
    document.getElementById('auth-switch-text').innerHTML = 'Already have an account? <b>Login</b>';
    navigateTo('page-auth');
}

function togglePass() {
    const i = document.getElementById('reg-pass'), ic = document.getElementById('eye-icon');
    i.type = i.type === 'password' ? 'text' : 'password';
    ic.classList.toggle('fa-eye'); ic.classList.toggle('fa-eye-slash');
}

function toggleAuth() {
    isLogin = !isLogin;
    document.getElementById('auth-title').innerText = isLogin ? 'Login' : 'Create Account';
    document.getElementById('signup-fields').classList.toggle('hidden', isLogin);
    document.getElementById('forgot-link').classList.toggle('hidden', !isLogin);
    document.getElementById('auth-switch-text').innerHTML = isLogin
        ? 'New here? <b>Create Account</b>' : 'Already have an account? <b>Login</b>';
}

async function handleAuth() {
    const email = document.getElementById('reg-email').value.trim();
    const pass  = document.getElementById('reg-pass').value;
    if (!email || !pass) { showToast('Fill all fields', 'error'); return; }
    const btn = document.getElementById('btn-main');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Please wait...';
    try {
        let data;
        if (isLogin) {
            data = await api('/auth/login', { method:'POST',
                body: JSON.stringify({ email, password: pass, role: activeRole }) });
        } else {
            const name  = document.getElementById('reg-name').value.trim();
            const phone = document.getElementById('reg-phone').value;
            const code  = document.getElementById('reg-isd').value;
            if (!name)              { showToast('Enter your full name', 'error'); return; }
            if (phone.length !== 10){ showToast('Enter valid 10-digit number', 'error'); return; }
            data = await api('/auth/register', { method:'POST',
                body: JSON.stringify({ name, email, password: pass, phone: code + phone, role: activeRole }) });
            showToast('Registered successfully!', 'success');
        }
        localStorage.setItem('ead_token', data.token);
        currentUser = data.user;
        document.getElementById('nav-logout-btn').classList.remove('hidden');
        routeToDashboard();
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = isLogin ? 'Login' : 'Register';
    }
}

function logout() {
    currentUser = null;
    localStorage.removeItem('ead_token');
    document.getElementById('nav-logout-btn').classList.add('hidden');
    navigateTo('page-landing');
    showToast('Logged out');
}

async function triggerForgot() {
    const email = prompt('Enter your registered email:');
    if (!email) return;
    if (prompt('Demo OTP: 1234. Enter OTP:') !== '1234') { showToast('Invalid OTP', 'error'); return; }
    const np = prompt('Enter new password:');
    if (!np) return;
    try {
        await api('/auth/forgot-password', { method:'POST', body: JSON.stringify({ email, newPassword: np }) });
        showToast('Password updated! Please login.', 'success');
    } catch (err) { showToast(err.message, 'error'); }
}

async function routeToDashboard() {
    await loadPublicData();
    const role = currentUser.role;
    if (role === 'client') {
        document.getElementById('client-name').textContent = currentUser.name.split(' ')[0];
        navigateTo('dash-client');
        clientTab('manager');
    } else if (role === 'manager') {
        navigateTo('dash-manager');
        loadManagerDash();
    } else if (role === 'owner') {
        navigateTo('dash-owner');
        loadOwnerDash();
    }
}

// ══════════════════════════════════════════════════════════════
//  LOAD PUBLIC DATA FROM DB
// ══════════════════════════════════════════════════════════════
async function loadPublicData() {
    try {
        const [m, v] = await Promise.all([ api('/profiles/managers'), api('/profiles/venues') ]);
        managersData = m;
        venuesData   = v;
    } catch (err) {
        showToast('Could not load listings: ' + err.message, 'error');
    }
}

// ══════════════════════════════════════════════════════════════
//  PUBLIC BROWSE (no login needed)
// ══════════════════════════════════════════════════════════════
async function browseTab(type) {
    document.getElementById('btab-mgr').classList.toggle('active', type === 'manager');
    document.getElementById('btab-ven').classList.toggle('active', type === 'venue');
    if (!managersData.length && !venuesData.length) await loadPublicData();
    renderGrid('browse-grid', type, false);
}

function clientTab(type) {
    document.getElementById('tab-mgr').classList.toggle('active', type === 'manager');
    document.getElementById('tab-own').classList.toggle('active', type === 'venue');
    renderGrid('market-grid', type, true);
}

function renderGrid(gridId, type, loggedIn) {
    const grid = document.getElementById(gridId);
    const data = type === 'manager' ? managersData : venuesData;
    if (!data.length) {
        grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:60px 20px;color:var(--white-dim)">'
            + '<i class="fa-solid fa-magnifying-glass" style="font-size:40px;color:var(--gold);display:block;margin-bottom:16px"></i>'
            + '<p>No ' + (type === 'manager' ? 'event managers' : 'venues') + ' listed yet.</p>'
            + '<p style="font-size:12px;margin-top:8px;color:var(--gold)">Be the first to register as a '
            + (type === 'manager' ? 'manager' : 'venue owner') + ' to appear here!</p></div>';
        return;
    }
    grid.innerHTML = data.map((item, i) => buildCard(item, type, i, loggedIn)).join('');
}

// ══════════════════════════════════════════════════════════════
//  CARD BUILDER
// ══════════════════════════════════════════════════════════════
function buildCard(item, type, idx, loggedIn) {
    const cover = item.cover_photo_uploaded || ('https://picsum.photos/seed/' + type + idx + '/800/600');
    const name  = type === 'manager' ? item.name : (item.venue_name || item.owner_name);
    const price = item.price_per_unit || '—';
    const enc   = encodeURIComponent(name);

    const bookBtn = loggedIn
        ? '<button class="btn-card-book" onclick="' + (type === 'manager'
            ? 'openMeetingModal(\'' + item.id + '\',\'' + enc + '\',\'' + price + '\')'
            : 'openBookingModal(\'' + item.id + '\',\'' + enc + '\',\'' + price + '\')') + '">'
          + (type === 'manager' ? '📅 Book Meeting' : '📍 Book Venue') + ' — ' + price + '</button>'
        : '<button class="btn-card-book" onclick="selectRole(\'client\'); navigateTo(\'page-auth\')" '
          + 'style="background:rgba(201,168,76,0.15);color:var(--gold);border:1px solid var(--gold)">'
          + '<i class="fa-solid fa-lock"></i> Login to Book</button>';

    return '<div class="card">'
        + '<img src="' + cover + '" class="card-img" loading="lazy" '
        + 'onerror="this.src=\'https://picsum.photos/seed/' + type + idx + '/800/600\'">'
        + '<div class="card-body">'
        + '<h3>' + name + '</h3>'
        + '<div class="card-meta"><span><i class="fa-solid fa-location-dot"></i> ' + (item.city || 'India') + '</span></div>'
        + '<div class="card-price">' + price + '</div>'
        + '<div class="card-btns" style="margin-top:12px">'
        + '<button class="btn-card-view" onclick="openDetail(\'' + item.id + '\',\'' + type + '\',' + idx + ',' + loggedIn + ')">'
        + '<i class="fa-solid fa-eye"></i> View</button>'
        + bookBtn + '</div></div></div>';
}

// ══════════════════════════════════════════════════════════════
//  DETAIL MODAL
// ══════════════════════════════════════════════════════════════
async function openDetail(id, type, imgIdx, loggedIn) {
    const data = type === 'manager' ? managersData : venuesData;
    const item = data.find(d => d.id === id);
    if (!item) return;

    const name  = type === 'manager' ? item.name : (item.venue_name || item.owner_name);
    const cover = item.cover_photo_uploaded || ('https://picsum.photos/seed/' + type + imgIdx + '/1200/800');
    const enc   = encodeURIComponent(name);

    // Fetch photos from DB
    let photos = [];
    try { photos = await api('/profiles/' + id + '/photos'); } catch (_) {}

    const gallery = photos.length
        ? '<div style="margin-bottom:20px"><span class="avail-label" style="display:block;margin-bottom:10px">'
          + '<i class="fa-solid fa-images" style="color:var(--gold)"></i>&nbsp; Photos (' + photos.length + ')</span>'
          + '<div class="detail-gallery">'
          + photos.slice(0, 6).map((ph, i) => {
              const isLast = i === 5 && photos.length > 6;
              return '<div class="detail-gallery-item' + (isLast ? ' more-overlay' : '') + '"'
                  + (isLast ? ' data-more="+' + (photos.length - 6) + ' more"' : '')
                  + ' onclick="openLightbox(' + JSON.stringify(photos).replace(/"/g,'&quot;') + ',' + i + ')">'
                  + '<img src="' + ph.data_url + '" alt=""></div>';
          }).join('') + '</div></div>' : '';

    const extra = type === 'manager'
        ? '<div class="detail-meta-grid">'
          + mkMeta('Speciality', item.speciality)
          + mkMeta('Experience', item.experience_yrs ? item.experience_yrs + ' yrs' : '—')
          + mkMeta('Rating', item.rating ? '⭐ ' + item.rating : '—')
          + mkMeta('City', item.city) + '</div>'
        : '<div class="detail-meta-grid">'
          + mkMeta('Type', item.venue_type)
          + mkMeta('Capacity', item.capacity ? item.capacity.toLocaleString() : '—')
          + mkMeta('City', item.city)
          + mkMeta('Price/Day', item.price_per_unit) + '</div>';

    const bioHtml = item.bio
        ? '<p style="color:var(--white-dim);font-size:14px;line-height:1.7;margin-bottom:18px">' + item.bio + '</p>' : '';

    const action = loggedIn
        ? '<button class="btn-detail-book" onclick="closeModal(\'detail-modal\'); '
          + (type === 'manager'
              ? 'openMeetingModal(\'' + id + '\',\'' + enc + '\',\'' + (item.price_per_unit||'') + '\')'
              : 'openBookingModal(\'' + id + '\',\'' + enc + '\',\'' + (item.price_per_unit||'') + '\')') + '">'
          + (type === 'manager' ? '📅 Book a Meeting' : '📍 Book This Venue') + '</button>'
        : '<button class="btn-detail-login" onclick="closeModal(\'detail-modal\'); selectRole(\'client\'); navigateTo(\'page-auth\')">Login to Book</button>';

    document.getElementById('detail-modal-content').innerHTML =
        '<img src="' + cover + '" class="detail-img" '
        + 'onerror="this.src=\'https://picsum.photos/seed/' + type + imgIdx + '/1200/800\'">'
        + '<div class="detail-name">' + name + '</div>'
        + '<div class="detail-city"><i class="fa-solid fa-location-dot"></i> ' + (item.city || 'India') + '</div>'
        + '<div class="detail-price-tag">' + (item.price_per_unit || '—') + '</div>'
        + bioHtml + extra + gallery
        + '<div class="detail-action-btns">' + action + '</div>';

    openModal('detail-modal');
}

function mkMeta(label, val) {
    return '<div class="detail-meta-item"><div class="dmi-label">' + label + '</div>'
        + '<div class="dmi-val">' + (val || '—') + '</div></div>';
}

// ══════════════════════════════════════════════════════════════
//  PROFILE SETUP (manager/owner → go live on homepage)
// ══════════════════════════════════════════════════════════════
function showProfileBanner(role, bannerId) {
    const b = document.getElementById(bannerId);
    if (!b) return;
    b.classList.remove('hidden');
    b.innerHTML = '<i class="fa-solid fa-circle-info"></i> '
        + 'Your profile is <b>not visible to clients yet</b>. Complete and publish it to appear on the homepage. '
        + '<button class="btn-banner" onclick="openProfileSetupModal(\'' + role + '\')">Complete Profile →</button>';
}

function openProfileSetupModal(role) {
    document.getElementById('profile-setup-role').value = role;
    document.getElementById('pf-mgr-fields').classList.toggle('hidden', role !== 'manager');
    document.getElementById('pf-venue-fields').classList.toggle('hidden', role !== 'owner');
    openModal('profile-setup-modal');
}

async function saveProfileSetup() {
    const role  = document.getElementById('profile-setup-role').value;
    const city  = document.getElementById('pf-city').value.trim();
    const price = document.getElementById('pf-price').value.trim();
    const bio   = document.getElementById('pf-bio').value.trim();
    if (!city || !price) { showToast('City and price are required', 'error'); return; }

    const payload = { city, price_per_unit: price, bio };
    if (role === 'manager') {
        payload.speciality     = document.getElementById('pf-speciality').value.trim();
        payload.experience_yrs = parseInt(document.getElementById('pf-exp').value) || 0;
    } else {
        payload.venue_name = document.getElementById('pf-venue-name').value.trim();
        payload.capacity   = parseInt(document.getElementById('pf-capacity').value) || 0;
        payload.venue_type = document.getElementById('pf-venue-type').value.trim();
        if (!payload.venue_name) { showToast('Venue name is required', 'error'); return; }
    }

    try {
        await api('/profiles/me', { method:'PUT', body: JSON.stringify(payload) });
        await api('/profiles/publish', { method:'POST', body: JSON.stringify({ is_published: true }) });
        showToast('🎉 Profile published! You\'re now live on the homepage!', 'success');
        closeModal('profile-setup-modal');
        const bannerId = role === 'manager' ? 'profile-publish-banner' : 'owner-publish-banner';
        document.getElementById(bannerId)?.classList.add('hidden');
        await loadPublicData();
    } catch (err) { showToast(err.message, 'error'); }
}

// ══════════════════════════════════════════════════════════════
//  VENUE BOOKING FLOW
// ══════════════════════════════════════════════════════════════
function openBookingModal(id, name, price) {
    bookingCtx   = { type:'venue', itemId:id, itemName:decodeURIComponent(name), itemPrice:price };
    selectedSlots = [];
    document.getElementById('booking-modal-title').textContent = 'Book Venue';
    document.getElementById('booking-modal-sub').textContent   = decodeURIComponent(name) + ' · ' + price;
    document.getElementById('bstep-slots').classList.add('hidden');
    document.getElementById('bstep-confirm').classList.add('hidden');
    document.getElementById('book-date').value = '';
    document.getElementById('book-date').min   = getTodayStr();
    openModal('booking-modal');
}

async function loadSlots() {
    const date = document.getElementById('book-date').value;
    if (!date) return;

    const item  = venuesData.find(v => v.id === bookingCtx.itemId);
    const avail = parseAvail(item?.availability_settings);
    if (avail?.workDays && !avail.workDays.includes(dayName(date))) {
        showToast('Venue is closed on ' + dayName(date) + 's — pick another date', 'error');
        document.getElementById('bstep-slots').classList.add('hidden');
        return;
    }

    selectedSlots = [];
    document.getElementById('bstep-slots').classList.remove('hidden');
    document.getElementById('bstep-confirm').classList.add('hidden');

    const startH = avail?.startTime ? Math.floor(toMins(avail.startTime)/60) : 6;
    const endH   = avail?.endTime   ? Math.floor(toMins(avail.endTime)/60)   : 24;
    const slots  = slots2hr(startH, endH);

    // Get blocked slots from DB
    let blocked = [];
    try {
        const bs = await api('/profiles/' + bookingCtx.itemId + '/blocked-slots?date=' + date);
        blocked  = bs.filter(b => b.block_date === date)
            .flatMap(b => Array.isArray(b.slot_starts) ? b.slot_starts : JSON.parse(b.slot_starts||'[]'));
    } catch (_) {}

    const grid = document.getElementById('slot-grid');
    grid.innerHTML = slots.map(s => {
        const taken = blocked.includes(s.start);
        return '<div class="slot-chip' + (taken ? ' slot-taken' : '') + '" data-start="' + s.start + '"'
            + ' onclick="' + (taken ? '' : 'toggleSlot(this)') + '">'
            + s.label + (taken ? '<br><small>Unavailable</small>' : '') + '</div>';
    }).join('');
    updateSlotSummary();
}

function toggleSlot(el) {
    const s = el.dataset.start;
    if (selectedSlots.includes(s)) {
        selectedSlots = selectedSlots.filter(x => x !== s);
        el.classList.remove('selected');
    } else if (!selectedSlots.length || isAdj(s, selectedSlots)) {
        selectedSlots.push(s);
        el.classList.add('selected');
    } else {
        showToast('Please select consecutive time slots', 'error');
    }
    updateSlotSummary();
}

function isAdj(ns, ex) {
    if (!ex.length) return true;
    const sorted = [...ex].sort((a,b) => parseInt(a)-parseInt(b));
    const h = parseInt(ns);
    return h === parseInt(sorted[sorted.length-1]) + 2 || h === parseInt(sorted[0]) - 2;
}

function updateSlotSummary() {
    const info    = document.getElementById('selected-slots-info');
    const confirm = document.getElementById('bstep-confirm');
    if (!selectedSlots.length) {
        info.textContent = 'Select one or more 2-hour slots';
        confirm.classList.add('hidden'); return;
    }
    const sorted = [...selectedSlots].sort((a,b) => parseInt(a)-parseInt(b));
    const sH = parseInt(sorted[0]), eH = parseInt(sorted[sorted.length-1]) + 2;
    const hrs = selectedSlots.length * 2;
    info.textContent = '✓ ' + selectedSlots.length + ' slot' + (selectedSlots.length>1?'s':'')
        + ' · ' + fmtHour(sH) + ' – ' + fmtHour(eH) + ' (' + hrs + ' hrs)';

    const item    = venuesData.find(v => v.id === bookingCtx.itemId);
    const avail   = parseAvail(item?.availability_settings);
    const sH2     = avail?.startTime ? Math.floor(toMins(avail.startTime)/60) : 6;
    const eH2     = avail?.endTime   ? Math.floor(toMins(avail.endTime)/60)   : 24;
    const allSlots= Math.floor((eH2 - sH2) / 2) || 9;
    const priceN  = parseInt((item?.price_per_unit||'500000').replace(/[^0-9]/g,'')) || 500000;
    const perSlot = Math.round(priceN / allSlots);
    const total   = perSlot * selectedSlots.length;
    const deposit = Math.round(total * 0.2);

    confirm.classList.remove('hidden');
    document.getElementById('booking-summary').innerHTML =
        sumRow('Venue',    bookingCtx.itemName)
        + sumRow('Date',   fmtDate(document.getElementById('book-date').value))
        + sumRow('Time',   fmtHour(sH) + ' – ' + fmtHour(eH))
        + sumRow('Duration', hrs + ' hours')
        + sumRow('Total',  '₹' + total.toLocaleString('en-IN'))
        + '<div class="sum-row sum-total" style="color:var(--gold)">'
        + '<span>Deposit (20%)</span><b>₹' + deposit.toLocaleString('en-IN') + '</b></div>';

    bookingCtx.totalPaise   = total * 100;
    bookingCtx.depositPaise = deposit * 100;
    bookingCtx.hourFrom     = sH;
    bookingCtx.hourTo       = eH;
}

async function confirmBooking() {
    if (!selectedSlots.length) { showToast('Select at least one slot', 'error'); return; }
    const date = document.getElementById('book-date').value;
    const item = venuesData.find(v => v.id === bookingCtx.itemId);
    closeModal('booking-modal');
    await startPayment({
        amount_paise:  bookingCtx.depositPaise,
        booking_type:  'venue',
        booking_data: { owner_id: item.id, book_date: date, slots: selectedSlots,
            hour_from: bookingCtx.hourFrom, hour_to: bookingCtx.hourTo,
            total_amount: bookingCtx.totalPaise, deposit_amount: bookingCtx.depositPaise },
        description: bookingCtx.itemName + ' · ' + fmtDate(date)
    });
}

// ══════════════════════════════════════════════════════════════
//  MEETING BOOKING FLOW
// ══════════════════════════════════════════════════════════════
function openMeetingModal(id, name, price) {
    bookingCtx  = { type:'manager', itemId:id, itemName:decodeURIComponent(name), itemPrice:price };
    selectedMeet = null;
    document.getElementById('meeting-modal-title').textContent = 'Schedule Meeting';
    document.getElementById('meeting-modal-sub').textContent   = 'with ' + decodeURIComponent(name);
    document.getElementById('mstep-slots').classList.add('hidden');
    document.getElementById('mstep-confirm').classList.add('hidden');
    document.getElementById('meet-date').value = '';
    document.getElementById('meet-date').min   = getTodayStr();
    openModal('meeting-modal');
}

async function loadMeetSlots() {
    const date  = document.getElementById('meet-date').value;
    if (!date) return;
    const item  = managersData.find(m => m.id === bookingCtx.itemId);
    const avail = parseAvail(item?.availability_settings) || DEFAULT_AVAIL;

    if (avail.workDays && !avail.workDays.includes(dayName(date))) {
        showToast('This manager is off on ' + dayName(date) + 's', 'error');
        document.getElementById('mstep-slots').classList.add('hidden'); return;
    }

    const slots = meetSlots(avail, date);
    document.getElementById('mstep-slots').classList.remove('hidden');
    document.getElementById('mstep-confirm').classList.add('hidden');
    selectedMeet = null;

    if (!slots.length) {
        document.getElementById('meet-slot-grid').innerHTML = '<p class="empty-state">No slots available for this day.</p>';
        return;
    }
    document.getElementById('meet-slot-grid').innerHTML = slots.map(s =>
        '<div class="slot-chip' + (s.taken ? ' slot-taken' : '') + '" '
        + 'data-slot=\'' + JSON.stringify(s) + '\' '
        + 'onclick="' + (s.taken ? '' : 'pickMeetSlot(this)') + '">'
        + s.label + (s.taken ? '<br><small>Booked</small>' : '') + '</div>'
    ).join('');
}

function pickMeetSlot(el) {
    document.querySelectorAll('#meet-slot-grid .slot-chip').forEach(c => c.classList.remove('selected'));
    el.classList.add('selected');
    selectedMeet = JSON.parse(el.dataset.slot);
    const date   = document.getElementById('meet-date').value;
    const item   = managersData.find(m => m.id === bookingCtx.itemId);
    const priceN = parseInt((item?.price_per_unit||'70000').replace(/[^0-9]/g,'')) || 70000;
    const dep    = Math.round(priceN * 0.2);
    document.getElementById('mstep-confirm').classList.remove('hidden');
    document.getElementById('meeting-summary').innerHTML =
        sumRow('Manager', bookingCtx.itemName)
        + sumRow('Date',  fmtDate(date) + ' (' + dayName(date) + ')')
        + sumRow('Time',  selectedMeet.label)
        + sumRow('Format','Online Video Call')
        + sumRow('Fee',   bookingCtx.itemPrice)
        + '<div class="sum-row" style="color:var(--gold)"><span>Deposit (20%)</span><b>₹'
        + dep.toLocaleString('en-IN') + '</b></div>';
    bookingCtx.depositPaise = dep * 100;
}

async function confirmMeeting() {
    if (!selectedMeet) { showToast('Select a time slot', 'error'); return; }
    const date = document.getElementById('meet-date').value;
    const item = managersData.find(m => m.id === bookingCtx.itemId);
    closeModal('meeting-modal');
    await startPayment({
        amount_paise: bookingCtx.depositPaise,
        booking_type: 'meeting',
        booking_data: { manager_id: item.id, meet_date: date,
            slot_start_min: selectedMeet.startMins, slot_end_min: selectedMeet.endMins,
            slot_label: selectedMeet.label },
        description: 'Meeting with ' + bookingCtx.itemName + ' · ' + fmtDate(date)
    });
}

// ══════════════════════════════════════════════════════════════
//  PAYMENT — Razorpay or Demo fallback
// ══════════════════════════════════════════════════════════════
async function startPayment({ amount_paise, booking_type, booking_data, description }) {
    showToast('Preparing payment...', '');
    let order;
    try { order = await api('/payments/create-order', { method:'POST', body: JSON.stringify({ amount_paise, booking_type }) }); }
    catch (err) { showToast('Payment setup failed: ' + err.message, 'error'); return; }

    // Real Razorpay checkout
    if (order.mode === 'razorpay' && typeof Razorpay !== 'undefined') {
        const rzp = new Razorpay({
            key: order.key_id, amount: order.amount, currency: 'INR',
            name: 'Events at Your Doorstep', description, order_id: order.razorpay_order_id,
            prefill: { name: currentUser.name, email: currentUser.email },
            theme: { color: '#C9A84C' },
            handler: async function(resp) {
                showToast('Verifying payment...', '');
                try {
                    await api('/payments/verify', { method:'POST', body: JSON.stringify({
                        razorpay_order_id:   resp.razorpay_order_id,
                        razorpay_payment_id: resp.razorpay_payment_id,
                        razorpay_signature:  resp.razorpay_signature,
                        payment_record_id:   order.payment_record_id,
                        booking_type, booking_data
                    })});
                    showToast('✅ Booking confirmed!', 'success');
                    if (booking_type === 'meeting')
                        setTimeout(() => { if (confirm('Booking confirmed! Start video call now?')) startVideoCall(bookingCtx.itemName); }, 800);
                } catch (err) { showToast('Verify failed: ' + err.message, 'error'); }
            },
            modal: { ondismiss: () => showToast('Payment cancelled', 'error') }
        });
        rzp.on('payment.failed', r => showToast('Payment failed: ' + r.error.description, 'error'));
        rzp.open();
        return;
    }

    // Demo payment modal (no Razorpay keys or script not loaded)
    document.getElementById('demo-pay-amount').textContent = '₹' + (amount_paise/100).toLocaleString('en-IN');
    document.getElementById('demo-pay-desc').textContent   = description;
    openModal('demo-payment-modal');

    window._demoPayConfirm = async function(method) {
        closeModal('demo-payment-modal');
        showToast('Processing ' + method + ' payment...', '');
        await new Promise(r => setTimeout(r, 1500));
        try {
            await api('/payments/verify', { method:'POST', body: JSON.stringify({
                razorpay_order_id:   order.razorpay_order_id,
                razorpay_payment_id: 'pay_demo_' + Date.now(),
                razorpay_signature:  'demo_signature',
                payment_record_id:   order.payment_record_id,
                booking_type, booking_data
            })});
            showToast('✅ Booking confirmed!', 'success');
            if (booking_type === 'meeting')
                setTimeout(() => { if (confirm('Booking confirmed!\n\nStart video call now?')) startVideoCall(bookingCtx.itemName); }, 600);
        } catch (err) { showToast(err.message, 'error'); }
    };
}

// ══════════════════════════════════════════════════════════════
//  MANAGER DASHBOARD
// ══════════════════════════════════════════════════════════════
async function loadManagerDash() {
    try {
        const p = await api('/profiles/me');
        const s = parseAvail(p.availability_settings);
        if (s) {
            document.querySelectorAll('#day-picker .day-btn')
                .forEach(b => b.classList.toggle('active', s.workDays?.includes(b.dataset.day)));
            document.getElementById('work-start').value         = s.startTime || '16:00';
            document.getElementById('work-end').value           = s.endTime   || '22:00';
            document.getElementById('meeting-duration').value   = s.meetingDuration || 40;
            maxMeetings = s.maxMeetings || 4;
            document.getElementById('max-meetings-val').textContent = maxMeetings;
            renderMgrSchedule(s);
        }
        if (!p.is_published) showProfileBanner('manager', 'profile-publish-banner');
    } catch (_) {}

    document.querySelectorAll('#day-picker .day-btn')
        .forEach(b => b.addEventListener('click', () => b.classList.toggle('active')));

    loadMgrRequests();
    loadPortfolio('manager');
}

function adjustMax(d)  { maxMeetings  = Math.max(1, Math.min(10, maxMeetings + d));  document.getElementById('max-meetings-val').textContent  = maxMeetings; }

async function saveManagerAvailability() {
    const workDays  = [...document.querySelectorAll('#day-picker .day-btn.active')].map(b => b.dataset.day);
    const startTime = document.getElementById('work-start').value;
    const endTime   = document.getElementById('work-end').value;
    const dur       = parseInt(document.getElementById('meeting-duration').value);
    if (!workDays.length)  { showToast('Select at least one working day', 'error'); return; }
    if (startTime >= endTime) { showToast('End time must be after start', 'error'); return; }
    const s = { workDays, startTime, endTime, maxMeetings, meetingDuration: dur };
    try {
        await api('/profiles/availability', { method:'POST', body: JSON.stringify(s) });
        showToast('Availability saved!', 'success');
        renderMgrSchedule(s);
    } catch (err) { showToast(err.message, 'error'); }
}

function renderMgrSchedule(s) {
    const slots = meetSlots(s, getTodayStr());
    const v = document.getElementById('manager-schedule-view');
    if (!slots.length) { v.innerHTML = '<p class="empty-state">No slots for today based on current settings.</p>'; return; }
    v.innerHTML = '<p style="font-size:12px;color:var(--white-dim);margin-bottom:12px">Today · Max '
        + s.maxMeetings + ' meetings · ' + s.meetingDuration + ' min each</p>'
        + slots.map(sl => '<div class="slot-schedule-item ' + (sl.taken ? 'booked' : '') + '">'
            + '<span class="slot-time">' + sl.label + '</span>'
            + '<span class="slot-status ' + (sl.taken ? 'taken' : 'free') + '">' + (sl.taken ? 'Booked' : 'Available') + '</span></div>'
        ).join('');
}

async function loadMgrRequests() {
    const el = document.getElementById('manager-requests');
    try {
        const { meetings } = await api('/payments/my-bookings');
        if (!meetings?.length) { el.innerHTML = '<p class="empty-state">No upcoming meetings.</p>'; return; }
        el.innerHTML = meetings.map(m =>
            '<div class="request-item">'
            + '<div class="req-name">' + m.client_name + '</div>'
            + '<div class="req-time"><i class="fa-solid fa-calendar"></i> ' + fmtDate(m.meet_date) + ' · ' + m.slot_label + '</div>'
            + '<div class="req-time"><i class="fa-solid fa-phone"></i> ' + (m.client_phone || '—') + '</div>'
            + '<div class="req-actions">'
            + '<button class="btn-accept" onclick="startVideoCall(\'' + m.client_name + '\')">'
            + '<i class="fa-solid fa-video"></i> Join Call</button></div></div>'
        ).join('');
    } catch (_) { el.innerHTML = '<p class="empty-state">Could not load.</p>'; }
}

// ══════════════════════════════════════════════════════════════
//  OWNER DASHBOARD
// ══════════════════════════════════════════════════════════════
async function loadOwnerDash() {
    try {
        const p = await api('/profiles/me');
        const s = parseAvail(p.availability_settings);
        if (s) {
            document.querySelectorAll('#owner-day-picker .day-btn')
                .forEach(b => b.classList.toggle('active', s.workDays?.includes(b.dataset.day)));
            document.getElementById('owner-open-start').value = s.startTime || '06:00';
            document.getElementById('owner-open-end').value   = s.endTime   || '23:00';
            ownerMaxBook = s.maxBookings || 6;
            document.getElementById('owner-max-val').textContent = ownerMaxBook;
            renderOwnerSchedule(s);
        }
        if (!p.is_published) showProfileBanner('owner', 'owner-publish-banner');
    } catch (_) {}

    document.querySelectorAll('#owner-day-picker .day-btn')
        .forEach(b => b.addEventListener('click', () => b.classList.toggle('active')));

    // Populate block dropdowns
    const hrs = slots2hr(0, 24);
    const from = document.getElementById('owner-block-from');
    const to   = document.getElementById('owner-block-to');
    from.innerHTML = hrs.map(s => '<option value="' + s.start + '">' + fmtHour(parseInt(s.start)) + '</option>').join('');
    to.innerHTML   = hrs.map(s => '<option value="' + (parseInt(s.start)+2) + '">' + fmtHour(parseInt(s.start)+2) + '</option>').join('');
    document.getElementById('owner-block-date').min = getTodayStr();

    loadOwnerBlocks();
    loadOwnerBookings();
    loadPortfolio('owner');
}

function adjustOwnerMax(d) { ownerMaxBook = Math.max(1, Math.min(20, ownerMaxBook+d)); document.getElementById('owner-max-val').textContent = ownerMaxBook; }

async function saveOwnerAvailability() {
    const workDays  = [...document.querySelectorAll('#owner-day-picker .day-btn.active')].map(b => b.dataset.day);
    const startTime = document.getElementById('owner-open-start').value;
    const endTime   = document.getElementById('owner-open-end').value;
    if (!workDays.length)     { showToast('Select at least one open day', 'error'); return; }
    if (startTime >= endTime) { showToast('Closing time must be after opening', 'error'); return; }
    const s = { workDays, startTime, endTime, maxBookings: ownerMaxBook };
    try {
        await api('/profiles/availability', { method:'POST', body: JSON.stringify(s) });
        showToast('Venue availability saved!', 'success');
        renderOwnerSchedule(s);
    } catch (err) { showToast(err.message, 'error'); }
}

function renderOwnerSchedule(s) {
    const sH   = Math.floor(toMins(s.startTime)/60), eH = Math.floor(toMins(s.endTime)/60);
    const today = dayName(getTodayStr());
    const open  = s.workDays?.includes(today);
    const v = document.getElementById('owner-schedule-view');
    v.innerHTML = '<p style="font-size:12px;color:var(--white-dim);margin-bottom:12px">Today (' + today
        + ') · <span style="color:' + (open ? '#2ECC71' : '#E74C3C') + '">' + (open ? 'OPEN' : 'CLOSED') + '</span></p>'
        + (open ? slots2hr(sH, eH).map(sl =>
            '<div class="slot-schedule-item"><span class="slot-time">' + sl.label + '</span>'
            + '<span class="slot-status free">Available</span></div>'
        ).join('') : '<p class="empty-state">Venue closed today.</p>');
}

async function addOwnerBlock() {
    const date   = document.getElementById('owner-block-date').value;
    const from   = parseInt(document.getElementById('owner-block-from').value);
    const to     = parseInt(document.getElementById('owner-block-to').value);
    const reason = document.getElementById('owner-block-reason').value;
    if (!date)        { showToast('Select a date', 'error'); return; }
    if (from >= to)   { showToast('End must be after start', 'error'); return; }
    const starts = [];
    for (let h = from; h < to; h += 2) starts.push(String(h));
    try {
        await api('/profiles/blocked-slots', { method:'POST', body: JSON.stringify({
            block_date: date, slot_starts: starts, hour_from: from, hour_to: to, reason
        })});
        showToast('Slots blocked on ' + fmtDate(date), 'success');
        document.getElementById('owner-block-reason').value = '';
        loadOwnerBlocks();
    } catch (err) { showToast(err.message, 'error'); }
}

async function loadOwnerBlocks() {
    const el = document.getElementById('owner-blocks-list');
    try {
        const bs = await api('/profiles/' + currentUser.id + '/blocked-slots?date=' + getTodayStr());
        if (!bs.length) { el.innerHTML = '<p class="empty-state">No blocked slots.</p>'; return; }
        el.innerHTML = bs.map(b =>
            '<div class="block-item">'
            + '<div class="block-date">' + fmtDate(b.block_date) + '</div>'
            + '<div class="block-slots">' + fmtHour(b.hour_from) + ' – ' + fmtHour(b.hour_to) + '</div>'
            + '<div class="block-reason">' + (b.reason || '') + '</div>'
            + '<button class="block-remove" onclick="removeBlock(\'' + b.id + '\')">'
            + '<i class="fa-solid fa-trash"></i></button></div>'
        ).join('');
    } catch (_) { el.innerHTML = '<p class="empty-state">Could not load.</p>'; }
}

async function removeBlock(id) {
    try { await api('/profiles/blocked-slots/' + id, { method:'DELETE' }); showToast('Block removed'); loadOwnerBlocks(); }
    catch (err) { showToast(err.message, 'error'); }
}

async function loadOwnerBookings() {
    const el = document.getElementById('owner-bookings-list');
    try {
        const { venues } = await api('/payments/my-bookings');
        if (!venues?.length) { el.innerHTML = '<p class="empty-state">No bookings yet.</p>'; return; }
        el.innerHTML = venues.map(b => {
            const slots = Array.isArray(b.slots) ? b.slots : JSON.parse(b.slots||'[]');
            return '<div class="block-item" style="border-color:rgba(39,174,96,0.35);background:rgba(39,174,96,0.04)">'
                + '<div class="block-date">' + fmtDate(b.book_date) + '</div>'
                + '<div class="block-slots" style="color:#2ECC71">' + fmtHour(b.hour_from) + ' – ' + fmtHour(b.hour_to)
                + ' (' + slots.length * 2 + ' hrs)</div>'
                + '<div class="block-reason">Client: ' + b.client_name + '</div></div>';
        }).join('');
    } catch (_) { el.innerHTML = '<p class="empty-state">Could not load.</p>'; }
}

// ══════════════════════════════════════════════════════════════
//  PORTFOLIO PHOTOS
// ══════════════════════════════════════════════════════════════
function handleDragOver(e)  { e.preventDefault(); e.currentTarget.classList.add('drag-over'); }
function handleDragLeave(e) { e.currentTarget.classList.remove('drag-over'); }
function handleDrop(e, role) {
    e.preventDefault(); e.currentTarget.classList.remove('drag-over');
    const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
    if (!files.length) { showToast('Drop image files only', 'error'); return; }
    uploadPhotos(files, role);
}
function handleFileSelect(e, role) {
    const files = Array.from(e.target.files);
    if (files.length) uploadPhotos(files, role);
    e.target.value = '';
}

async function uploadPhotos(files, role) {
    const MAX = 5 * 1024 * 1024;
    const valid = files.filter(f => {
        if (!['image/jpeg','image/png','image/webp'].includes(f.type)) { showToast(f.name + ': JPG/PNG/WEBP only', 'error'); return false; }
        if (f.size > MAX) { showToast(f.name + ': max 5MB', 'error'); return false; }
        return true;
    });
    if (!valid.length) return;
    const pre = role === 'manager' ? 'mgr' : 'own';
    const pw = document.getElementById(pre+'-upload-progress');
    const pf = document.getElementById(pre+'-progress-fill');
    const pl = document.getElementById(pre+'-progress-label');
    pw.classList.remove('hidden'); pf.style.width = '0%';
    for (let i = 0; i < valid.length; i++) {
        pl.textContent = 'Processing ' + (i+1) + '/' + valid.length + ': ' + valid[i].name;
        pf.style.width = Math.round(((i+0.5)/valid.length)*100) + '%';
        try {
            const raw  = await readFile(valid[i]);
            const comp = await compress(raw, 1200, 0.82);
            await api('/profiles/photos', { method:'POST', body: JSON.stringify({ data_url: comp, caption: '' }) });
        } catch (err) { showToast('Failed: ' + valid[i].name, 'error'); }
    }
    pf.style.width = '100%';
    pl.textContent = 'Done! ' + valid.length + ' photo' + (valid.length>1?'s':'') + ' added';
    setTimeout(() => pw.classList.add('hidden'), 2000);
    showToast('✓ ' + valid.length + ' photo' + (valid.length>1?'s':'') + ' uploaded', 'success');
    loadPortfolio(role);
}

function readFile(f) {
    return new Promise((res,rej) => { const r = new FileReader(); r.onload = e => res(e.target.result); r.onerror = rej; r.readAsDataURL(f); });
}
function compress(url, max, q) {
    return new Promise(res => {
        const img = new Image(); img.onload = () => {
            let w=img.width,h=img.height;
            if(w>max||h>max){if(w>h){h=Math.round(h*max/w);w=max;}else{w=Math.round(w*max/h);h=max;}}
            const c=document.createElement('canvas'); c.width=w;c.height=h;
            c.getContext('2d').drawImage(img,0,0,w,h); res(c.toDataURL('image/jpeg',q));
        }; img.src=url;
    });
}

async function loadPortfolio(role) {
    const pre  = role === 'manager' ? 'mgr' : 'own';
    const grid = document.getElementById(pre+'-portfolio-grid');
    const stat = document.getElementById(pre+'-portfolio-stats');
    if (!grid) return;
    let photos = [];
    try { photos = await api('/profiles/' + currentUser.id + '/photos'); } catch (_) {}
    if (!photos.length) { grid.innerHTML = ''; stat.innerHTML = ''; return; }
    grid.innerHTML = photos.map((ph, i) =>
        '<div class="photo-card">'
        + (ph.is_cover ? '<span class="cover-badge">Cover</span>' : '')
        + '<img src="' + ph.data_url + '" alt="' + (ph.caption||'') + '" loading="lazy">'
        + '<div class="photo-overlay">'
        + '<p class="photo-caption">' + (ph.caption || '<em style="opacity:.5">No caption</em>') + '</p>'
        + '<div class="photo-actions">'
        + '<button class="photo-action-btn" onclick="openLightbox('
            + JSON.stringify(photos).replace(/"/g,'&quot;') + ',' + i + ')"><i class="fa-solid fa-expand"></i></button>'
        + '<button class="photo-action-btn" onclick="editCaption(\'' + ph.id + '\',\'' + role + '\',\''
            + encodeURIComponent(ph.caption||'') + '\')"><i class="fa-solid fa-pencil"></i></button>'
        + (!ph.is_cover ? '<button class="photo-action-btn cover-btn" onclick="setCover(\'' + ph.id + '\',\'' + role + '\')">'
            + '<i class="fa-solid fa-star"></i></button>' : '')
        + '</div></div></div>'
    ).join('');
    const kb = photos.reduce((a,p) => a + Math.round(p.data_url.length*0.75/1024), 0);
    stat.innerHTML = '<span><i class="fa-solid fa-images"></i> ' + photos.length + ' photo' + (photos.length!==1?'s':'') + '</span>'
        + '<span><i class="fa-solid fa-hard-drive"></i> ~' + (kb>1024?(kb/1024).toFixed(1)+' MB':kb+' KB') + '</span>';
}

function editCaption(photoId, role, caption) {
    document.getElementById('caption-input').value     = decodeURIComponent(caption||'');
    document.getElementById('caption-photo-id').value  = photoId;
    document.getElementById('caption-role-type').value = role;
    openModal('caption-modal');
}
async function saveCaption() {
    const id   = document.getElementById('caption-photo-id').value;
    const role = document.getElementById('caption-role-type').value;
    const cap  = document.getElementById('caption-input').value.trim();
    try { await api('/profiles/photos/'+id+'/caption', { method:'PUT', body: JSON.stringify({caption:cap}) }); showToast('Caption saved','success'); closeModal('caption-modal'); loadPortfolio(role); }
    catch (err) { showToast(err.message,'error'); }
}
async function deletePhoto() {
    const id   = document.getElementById('caption-photo-id').value;
    const role = document.getElementById('caption-role-type').value;
    if (!confirm('Delete this photo?')) return;
    try { await api('/profiles/photos/'+id, { method:'DELETE' }); closeModal('caption-modal'); showToast('Photo deleted'); loadPortfolio(role); }
    catch (err) { showToast(err.message,'error'); }
}
async function setCover(id, role) {
    try { await api('/profiles/photos/'+id+'/cover', { method:'PUT' }); showToast('Cover updated ✓','success'); loadPortfolio(role); }
    catch (err) { showToast(err.message,'error'); }
}

// ══════════════════════════════════════════════════════════════
//  LIGHTBOX
// ══════════════════════════════════════════════════════════════
function openLightbox(photos, idx) {
    lbPhotos = photos; lbIndex = idx;
    updateLB();
    document.getElementById('lightbox').classList.remove('hidden');
    document.addEventListener('keydown', lbKey);
}
function updateLB() {
    const ph = lbPhotos[lbIndex];
    document.getElementById('lightbox-img').src       = ph.data_url;
    document.getElementById('lightbox-caption').textContent = ph.caption||'';
    document.getElementById('lightbox-counter').textContent = (lbIndex+1)+' / '+lbPhotos.length;
}
function lightboxNav(d) { lbIndex = (lbIndex+d+lbPhotos.length)%lbPhotos.length; updateLB(); }
function closeLightbox(e) {
    if (e && e.target !== document.getElementById('lightbox')) return;
    document.getElementById('lightbox').classList.add('hidden');
    document.removeEventListener('keydown', lbKey);
}
function lbKey(e) {
    if (e.key==='ArrowRight') lightboxNav(1);
    else if (e.key==='ArrowLeft') lightboxNav(-1);
    else if (e.key==='Escape') { document.getElementById('lightbox').classList.add('hidden'); document.removeEventListener('keydown',lbKey); }
}

// ══════════════════════════════════════════════════════════════
//  VIDEO CALL (WebRTC — embedded in site)
// ══════════════════════════════════════════════════════════════
async function startVideoCall(guestName) {
    document.getElementById('call-title').textContent = 'Meeting with ' + guestName;
    document.getElementById('video-overlay').classList.remove('hidden');
    callSeconds = 0; clearInterval(callInterval);
    callInterval = setInterval(() => {
        callSeconds++;
        document.getElementById('call-timer').textContent =
            String(Math.floor(callSeconds/60)).padStart(2,'0') + ':' + String(callSeconds%60).padStart(2,'0');
    }, 1000);
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        document.getElementById('local-video').srcObject = localStream;
        document.getElementById('cam-placeholder').style.display = 'none';
    } catch (_) { showToast('Camera/mic access denied — audio only', 'error'); }
}
function endCall() {
    clearInterval(callInterval);
    [localStream, screenStream].forEach(s => s?.getTracks().forEach(t => t.stop()));
    localStream = screenStream = null;
    document.getElementById('video-overlay').classList.add('hidden');
    document.getElementById('local-video').srcObject  = null;
    document.getElementById('remote-video').srcObject = null;
    document.getElementById('cam-placeholder').style.display = 'flex';
    micOn = camOn = true;
    document.getElementById('btn-mic').classList.remove('muted');
    document.getElementById('btn-cam').classList.remove('off');
    showToast('Call ended · ' + document.getElementById('call-timer').textContent + ' duration');
}
function toggleMic()    { if (!localStream) return; micOn = !micOn; localStream.getAudioTracks().forEach(t=>t.enabled=micOn); document.getElementById('btn-mic').classList.toggle('muted',!micOn); }
function toggleCamera() { if (!localStream) return; camOn = !camOn; localStream.getVideoTracks().forEach(t=>t.enabled=camOn); document.getElementById('btn-cam').classList.toggle('off',!camOn); }
async function toggleScreen() {
    const btn = document.getElementById('btn-screen');
    if (screenStream) { screenStream.getTracks().forEach(t=>t.stop()); screenStream=null; document.getElementById('remote-video').srcObject=null; btn.classList.remove('selected'); showToast('Screen sharing stopped'); return; }
    try {
        screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        document.getElementById('remote-video').srcObject = screenStream; btn.classList.add('selected');
        showToast('Sharing screen — clients can see your presentation');
        screenStream.getVideoTracks()[0].onended = () => { screenStream=null; document.getElementById('remote-video').srcObject=null; btn.classList.remove('selected'); };
    } catch (_) { showToast('Screen sharing cancelled'); }
}

// ══════════════════════════════════════════════════════════════
//  HELPERS — Time, Slots, Formatting
// ══════════════════════════════════════════════════════════════
function slots2hr(from, to) {
    const s = [];
    for (let h = from; h < to; h += 2)
        s.push({ start: String(h), label: fmtHour(h) + ' – ' + fmtHour(h+2) });
    return s;
}

function meetSlots(s, date, bookedMins = []) {
    const sM   = toMins(s.startTime || '16:00');
    const eM   = toMins(s.endTime   || '22:00');
    const dur  = s.meetingDuration || 40;
    const max  = s.maxMeetings     || 4;
    const gap  = Math.floor((eM - sM) / max);
    const out  = [];
    for (let i = 0; i < max; i++) {
        const st = sM + i * gap + 10;
        if (st + dur > eM) break;
        out.push({ startMins: st, endMins: st + dur,
            label: minsToTime(st) + ' – ' + minsToTime(st + dur),
            taken: bookedMins.includes(st) });
    }
    return out;
}

function fmtHour(h) { const hr=h%24,suf=hr>=12?'PM':'AM',d=hr===0?12:hr>12?hr-12:hr; return d+':00 '+suf; }
function minsToTime(m) { const h=Math.floor(m/60)%24,mn=m%60,suf=h>=12?'PM':'AM',d=h===0?12:h>12?h-12:h; return d+':'+String(mn).padStart(2,'0')+' '+suf; }
function toMins(t)  { const [h,m]=(t||'0:0').split(':').map(Number); return h*60+(m||0); }
function dayName(ds) { return ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][new Date(ds+'T00:00:00').getDay()]; }
function getTodayStr() { return new Date().toISOString().split('T')[0]; }
function fmtDate(ds) { return new Date(ds+'T00:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric',weekday:'short'}); }
function parseAvail(v) { if (!v) return null; if (typeof v === 'string') { try { return JSON.parse(v); } catch(_){ return null; } } return v; }
function sumRow(label, val) { return '<div class="sum-row"><span>' + label + '</span><b>' + (val||'—') + '</b></div>'; }

// ══════════════════════════════════════════════════════════════
//  MODAL + TOAST HELPERS
// ══════════════════════════════════════════════════════════════
function openModal(id)  { document.getElementById(id)?.classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id)?.classList.add('hidden'); }

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.modal-overlay').forEach(o =>
        o.addEventListener('click', e => { if (e.target === o) o.classList.add('hidden'); })
    );
});

let _toastTimer;
function showToast(msg, type = '') {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className   = 'toast' + (type ? ' ' + type : '');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}

// ══════════════════════════════════════════════════════════════
//  INIT — auto-login from saved token, load public data
// ══════════════════════════════════════════════════════════════
(async function init() {
    // Try to restore session from saved token
    const token = localStorage.getItem('ead_token');
    if (token) {
        try {
            const user = await api('/auth/me');
            currentUser = user;
            document.getElementById('nav-logout-btn').classList.remove('hidden');
        } catch (_) {
            localStorage.removeItem('ead_token'); // expired
        }
    }

    // Load published managers & venues from DB (public — no auth needed)
    await loadPublicData();

    // Render public browse grid with real DB data
    renderGrid('browse-grid', 'manager', false);
})();
