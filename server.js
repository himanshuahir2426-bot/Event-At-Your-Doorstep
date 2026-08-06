require('dotenv').config();
const express  = require('express');
const mysql    = require('mysql2/promise');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const cors     = require('cors');
const crypto   = require('crypto');
const { v4: uuidv4 } = require('uuid');

// ── Razorpay (optional — if keys not set, demo mode is used) ──
let Razorpay;
try { Razorpay = require('razorpay'); } catch (_) {}

const app  = express();
const PORT = process.env.PORT || 5000;

// ── CORS ──────────────────────────────────────────────────────
app.use(cors({
    origin: ['http://localhost:3000','http://127.0.0.1:5500',
             'http://localhost:5500','http://localhost:5173', 'null'],
    credentials: true
}));

// Raw body for Razorpay webhook — must come before express.json
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));

// JSON body parser — 20MB limit for base64 photo uploads
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// ══════════════════════════════════════════════════════════════
//  DATABASE CONNECTION
// ══════════════════════════════════════════════════════════════
const db = mysql.createPool({
    host:               process.env.DB_HOST     || 'localhost',
    port:               process.env.DB_PORT     || 3306,
    user:               process.env.DB_USER     || 'root',
    password:           process.env.DB_PASSWORD || '',
    database:           process.env.DB_NAME     || 'ead_db',
    waitForConnections: true,
    connectionLimit:    10,
    charset:            'utf8mb4'
});

// Test DB on startup
(async () => {
    try {
        await db.query('SELECT 1');
        console.log('✅  MySQL connected to:', process.env.DB_NAME || 'ead_db');
    } catch (err) {
        console.error('❌  MySQL error:', err.message);
        console.error('    Check your .env DB settings and make sure MySQL is running.');
    }
})();

// ══════════════════════════════════════════════════════════════
//  AUTH MIDDLEWARE
// ══════════════════════════════════════════════════════════════
function auth(req, res, next) {
    const header = req.headers['authorization'];
    if (!header || !header.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'No token — please login' });
    }
    try {
        req.user = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET || 'ead_secret');
        next();
    } catch {
        res.status(401).json({ error: 'Token expired — please login again' });
    }
}

function role(...roles) {
    return (req, res, next) => {
        if (!roles.includes(req.user.role))
            return res.status(403).json({ error: 'Access denied for your role' });
        next();
    };
}

// ══════════════════════════════════════════════════════════════
//  HEALTH CHECK
// ══════════════════════════════════════════════════════════════
app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// ══════════════════════════════════════════════════════════════
//  AUTH ROUTES
// ══════════════════════════════════════════════════════════════

// POST /api/auth/register
app.post('/api/auth/register', async (req, res) => {
    const { name, email, password, phone, role: userRole } = req.body;
    if (!name || !email || !password || !userRole)
        return res.status(400).json({ error: 'name, email, password, role are required' });
    if (!['client','manager','owner'].includes(userRole))
        return res.status(400).json({ error: 'Role must be client, manager, or owner' });
    if (password.length < 8 || !/[!@#$%^&*]/.test(password))
        return res.status(400).json({ error: 'Password must be 8+ chars and include a symbol like ! @ # $' });
    try {
        const [existing] = await db.query('SELECT id FROM users WHERE email=?', [email]);
        if (existing.length) return res.status(409).json({ error: 'Email already registered — please login' });

        const id   = uuidv4();
        const hash = await bcrypt.hash(password, 12);
        await db.query('INSERT INTO users (id,name,email,password_hash,phone,role) VALUES (?,?,?,?,?,?)',
            [id, name, email, hash, phone || null, userRole]);

        // Auto-create empty profile for manager/owner
        if (userRole !== 'client') {
            await db.query('INSERT INTO profiles (id,user_id,is_published) VALUES (?,?,0)',
                [uuidv4(), id]);
        }

        const token = jwt.sign({ id, email, role: userRole, name },
            process.env.JWT_SECRET || 'ead_secret', { expiresIn: '7d' });
        res.status(201).json({ token, user: { id, name, email, role: userRole } });
    } catch (err) {
        console.error('Register error:', err.message);
        res.status(500).json({ error: 'Server error during registration' });
    }
});

// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
    const { email, password, role: roleCheck } = req.body;
    if (!email || !password)
        return res.status(400).json({ error: 'Email and password required' });
    try {
        const [rows] = await db.query(
            'SELECT id,name,email,password_hash,role,is_active FROM users WHERE email=?', [email]);
        if (!rows.length)
            return res.status(401).json({ error: 'Invalid email or password' });
        const u = rows[0];
        if (!u.is_active)
            return res.status(403).json({ error: 'Account deactivated' });
        if (roleCheck && u.role !== roleCheck)
            return res.status(403).json({ error: `This account is a ${u.role} account — please select the correct role` });
        if (!await bcrypt.compare(password, u.password_hash))
            return res.status(401).json({ error: 'Invalid email or password' });
        const token = jwt.sign({ id: u.id, email: u.email, role: u.role, name: u.name },
            process.env.JWT_SECRET || 'ead_secret', { expiresIn: '7d' });
        res.json({ token, user: { id: u.id, name: u.name, email: u.email, role: u.role } });
    } catch (err) {
        console.error('Login error:', err.message);
        res.status(500).json({ error: 'Server error during login' });
    }
});

// GET /api/auth/me
app.get('/api/auth/me', auth, async (req, res) => {
    try {
        const [rows] = await db.query(
            'SELECT id,name,email,phone,role,created_at FROM users WHERE id=?', [req.user.id]);
        if (!rows.length) return res.status(404).json({ error: 'User not found' });
        res.json(rows[0]);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// POST /api/auth/forgot-password  (demo: direct reset)
app.post('/api/auth/forgot-password', async (req, res) => {
    const { email, newPassword } = req.body;
    if (!email || !newPassword) return res.status(400).json({ error: 'email and newPassword required' });
    try {
        const [rows] = await db.query('SELECT id FROM users WHERE email=?', [email]);
        if (!rows.length) return res.status(404).json({ error: 'Email not found' });
        const hash = await bcrypt.hash(newPassword, 12);
        await db.query('UPDATE users SET password_hash=? WHERE email=?', [hash, email]);
        res.json({ message: 'Password updated' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// ══════════════════════════════════════════════════════════════
//  PROFILE ROUTES
// ══════════════════════════════════════════════════════════════

// GET /api/profiles/managers — public list of published managers
app.get('/api/profiles/managers', async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT u.id, u.name, u.phone,
                   p.city, p.bio, p.price_per_unit,
                   p.speciality, p.experience_yrs, p.rating,
                   p.availability_settings,
                   (SELECT pp.data_url FROM portfolio_photos pp
                    WHERE pp.user_id=u.id AND pp.is_cover=1 LIMIT 1) AS cover_photo_uploaded
            FROM users u
            JOIN profiles p ON p.user_id=u.id
            WHERE u.role='manager' AND p.is_published=1 AND u.is_active=1
            ORDER BY p.rating DESC, u.created_at DESC
        `);
        res.json(rows);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// GET /api/profiles/venues — public list of published venues
app.get('/api/profiles/venues', async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT u.id, u.name AS owner_name, u.phone,
                   p.city, p.bio, p.price_per_unit,
                   p.venue_name, p.capacity, p.venue_type,
                   p.availability_settings,
                   (SELECT pp.data_url FROM portfolio_photos pp
                    WHERE pp.user_id=u.id AND pp.is_cover=1 LIMIT 1) AS cover_photo_uploaded
            FROM users u
            JOIN profiles p ON p.user_id=u.id
            WHERE u.role='owner' AND p.is_published=1 AND u.is_active=1
            ORDER BY u.created_at DESC
        `);
        res.json(rows);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// GET /api/profiles/me
app.get('/api/profiles/me', auth, role('manager','owner'), async (req, res) => {
    try {
        const [rows] = await db.query('SELECT * FROM profiles WHERE user_id=?', [req.user.id]);
        if (!rows.length) return res.status(404).json({ error: 'Profile not found' });
        const p = rows[0];
        if (p.availability_settings && typeof p.availability_settings === 'string') {
            try { p.availability_settings = JSON.parse(p.availability_settings); } catch (_) {}
        }
        res.json(p);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// PUT /api/profiles/me — update profile fields
app.put('/api/profiles/me', auth, role('manager','owner'), async (req, res) => {
    const { city, bio, price_per_unit, speciality, experience_yrs, rating,
            venue_name, capacity, venue_type, availability_settings } = req.body;
    try {
        const [ex] = await db.query('SELECT id FROM profiles WHERE user_id=?', [req.user.id]);
        if (!ex.length)
            await db.query('INSERT INTO profiles (id,user_id,is_published) VALUES (?,?,0)', [uuidv4(), req.user.id]);

        await db.query(`
            UPDATE profiles SET
                city=COALESCE(?,city), bio=COALESCE(?,bio),
                price_per_unit=COALESCE(?,price_per_unit),
                speciality=COALESCE(?,speciality),
                experience_yrs=COALESCE(?,experience_yrs),
                rating=COALESCE(?,rating),
                venue_name=COALESCE(?,venue_name),
                capacity=COALESCE(?,capacity),
                venue_type=COALESCE(?,venue_type),
                availability_settings=COALESCE(?,availability_settings)
            WHERE user_id=?`,
            [city,bio,price_per_unit,speciality,experience_yrs,rating,
             venue_name,capacity,venue_type,
             availability_settings ? JSON.stringify(availability_settings) : null,
             req.user.id]);
        res.json({ message: 'Profile updated' });
    } catch (err) {
        console.error('Profile update error:', err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

// POST /api/profiles/publish — go live on homepage
app.post('/api/profiles/publish', auth, role('manager','owner'), async (req, res) => {
    const { is_published } = req.body;
    try {
        const [rows] = await db.query('SELECT * FROM profiles WHERE user_id=?', [req.user.id]);
        if (!rows.length) return res.status(400).json({ error: 'Complete your profile first' });
        const p = rows[0];
        if (is_published) {
            if (!p.city)           return res.status(400).json({ error: 'Add your city before publishing' });
            if (!p.price_per_unit) return res.status(400).json({ error: 'Add your price before publishing' });
            if (req.user.role === 'owner' && !p.venue_name)
                return res.status(400).json({ error: 'Add your venue name before publishing' });
        }
        await db.query('UPDATE profiles SET is_published=? WHERE user_id=?',
            [is_published ? 1 : 0, req.user.id]);
        res.json({ message: is_published ? 'Profile is now live on the homepage!' : 'Profile hidden' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// POST /api/profiles/availability — save schedule settings
app.post('/api/profiles/availability', auth, role('manager','owner'), async (req, res) => {
    try {
        await db.query('UPDATE profiles SET availability_settings=? WHERE user_id=?',
            [JSON.stringify(req.body), req.user.id]);
        res.json({ message: 'Availability saved' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// ── PORTFOLIO PHOTOS ──────────────────────────────────────────

// GET /api/profiles/:userId/photos — public
app.get('/api/profiles/:userId/photos', async (req, res) => {
    try {
        const [rows] = await db.query(
            'SELECT id,data_url,caption,is_cover,sort_order FROM portfolio_photos WHERE user_id=? ORDER BY is_cover DESC,sort_order ASC,created_at ASC',
            [req.params.userId]);
        res.json(rows);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// POST /api/profiles/photos — upload photo
app.post('/api/profiles/photos', auth, role('manager','owner'), async (req, res) => {
    const { data_url, caption } = req.body;
    if (!data_url) return res.status(400).json({ error: 'data_url required' });
    if (data_url.length > 7*1024*1024)
        return res.status(400).json({ error: 'Image too large — max 5MB' });
    try {
        const [cnt] = await db.query('SELECT COUNT(*) AS c FROM portfolio_photos WHERE user_id=?', [req.user.id]);
        const isFirst = cnt[0].c === 0;
        const id = uuidv4();
        await db.query('INSERT INTO portfolio_photos (id,user_id,data_url,caption,is_cover,sort_order) VALUES (?,?,?,?,?,?)',
            [id, req.user.id, data_url, caption||'', isFirst?1:0, cnt[0].c]);
        if (isFirst)
            await db.query('UPDATE profiles SET cover_photo=? WHERE user_id=?', [data_url, req.user.id]);
        res.status(201).json({ id, is_cover: isFirst });
    } catch (err) {
        console.error('Photo upload error:', err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

// PUT /api/profiles/photos/:id/caption
app.put('/api/profiles/photos/:id/caption', auth, role('manager','owner'), async (req, res) => {
    try {
        await db.query('UPDATE portfolio_photos SET caption=? WHERE id=? AND user_id=?',
            [req.body.caption, req.params.id, req.user.id]);
        res.json({ message: 'Caption updated' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// PUT /api/profiles/photos/:id/cover — set as cover
app.put('/api/profiles/photos/:id/cover', auth, role('manager','owner'), async (req, res) => {
    try {
        await db.query('UPDATE portfolio_photos SET is_cover=0 WHERE user_id=?', [req.user.id]);
        await db.query('UPDATE portfolio_photos SET is_cover=1 WHERE id=? AND user_id=?',
            [req.params.id, req.user.id]);
        const [rows] = await db.query('SELECT data_url FROM portfolio_photos WHERE id=?', [req.params.id]);
        if (rows.length)
            await db.query('UPDATE profiles SET cover_photo=? WHERE user_id=?', [rows[0].data_url, req.user.id]);
        res.json({ message: 'Cover updated' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// DELETE /api/profiles/photos/:id
app.delete('/api/profiles/photos/:id', auth, role('manager','owner'), async (req, res) => {
    try {
        const [rows] = await db.query('SELECT is_cover FROM portfolio_photos WHERE id=? AND user_id=?',
            [req.params.id, req.user.id]);
        if (!rows.length) return res.status(404).json({ error: 'Photo not found' });
        await db.query('DELETE FROM portfolio_photos WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
        if (rows[0].is_cover) {
            const [rem] = await db.query('SELECT id,data_url FROM portfolio_photos WHERE user_id=? LIMIT 1', [req.user.id]);
            if (rem.length) {
                await db.query('UPDATE portfolio_photos SET is_cover=1 WHERE id=?', [rem[0].id]);
                await db.query('UPDATE profiles SET cover_photo=? WHERE user_id=?', [rem[0].data_url, req.user.id]);
            } else {
                await db.query('UPDATE profiles SET cover_photo=NULL WHERE user_id=?', [req.user.id]);
            }
        }
        res.json({ message: 'Photo deleted' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// ── BLOCKED SLOTS ─────────────────────────────────────────────

// GET /api/profiles/:userId/blocked-slots
app.get('/api/profiles/:userId/blocked-slots', async (req, res) => {
    try {
        const { date } = req.query;
        const q = date
            ? 'SELECT * FROM blocked_slots WHERE owner_id=? AND block_date>=? ORDER BY block_date ASC'
            : 'SELECT * FROM blocked_slots WHERE owner_id=? ORDER BY block_date ASC';
        const p = date ? [req.params.userId, date] : [req.params.userId];
        const [rows] = await db.query(q, p);
        rows.forEach(r => { if (typeof r.slot_starts === 'string') try { r.slot_starts = JSON.parse(r.slot_starts); } catch(_) {} });
        res.json(rows);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// POST /api/profiles/blocked-slots
app.post('/api/profiles/blocked-slots', auth, role('owner'), async (req, res) => {
    const { block_date, slot_starts, hour_from, hour_to, reason } = req.body;
    if (!block_date || !slot_starts || hour_from===undefined || hour_to===undefined)
        return res.status(400).json({ error: 'block_date, slot_starts, hour_from, hour_to required' });
    try {
        const id = uuidv4();
        await db.query('INSERT INTO blocked_slots (id,owner_id,block_date,slot_starts,hour_from,hour_to,reason) VALUES (?,?,?,?,?,?,?)',
            [id, req.user.id, block_date, JSON.stringify(slot_starts), hour_from, hour_to, reason||'']);
        res.status(201).json({ id, message: 'Slots blocked' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// DELETE /api/profiles/blocked-slots/:id
app.delete('/api/profiles/blocked-slots/:id', auth, role('owner'), async (req, res) => {
    try {
        await db.query('DELETE FROM blocked_slots WHERE id=? AND owner_id=?', [req.params.id, req.user.id]);
        res.json({ message: 'Block removed' });
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// ══════════════════════════════════════════════════════════════
//  PAYMENT ROUTES
// ══════════════════════════════════════════════════════════════

// POST /api/payments/create-order
app.post('/api/payments/create-order', auth, async (req, res) => {
    const { amount_paise, booking_type } = req.body;
    if (!amount_paise || !booking_type)
        return res.status(400).json({ error: 'amount_paise and booking_type required' });

    const paymentId = uuidv4();
    const amountDisplay = '₹' + (amount_paise/100).toLocaleString('en-IN');

    // If Razorpay keys are configured, create real order
    if (Razorpay && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_ID !== 'rzp_test_XXXXXXXXXXXX') {
        try {
            const rzp = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
            const order = await rzp.orders.create({ amount: amount_paise, currency: 'INR', receipt: 'ead_' + Date.now() });
            await db.query('INSERT INTO payments (id,user_id,razorpay_order_id,amount_paise,amount_display,booking_type,status) VALUES (?,?,?,?,?,?,?)',
                [paymentId, req.user.id, order.id, amount_paise, amountDisplay, booking_type, 'created']);
            return res.json({ payment_record_id: paymentId, razorpay_order_id: order.id, amount: amount_paise, key_id: process.env.RAZORPAY_KEY_ID, mode: 'razorpay' });
        } catch (err) {
            console.error('Razorpay error:', err.message);
            return res.status(500).json({ error: 'Razorpay order creation failed' });
        }
    }

    // Demo mode — no Razorpay keys, create a local order
    const demoOrderId = 'demo_order_' + Date.now();
    await db.query('INSERT INTO payments (id,user_id,razorpay_order_id,amount_paise,amount_display,booking_type,status) VALUES (?,?,?,?,?,?,?)',
        [paymentId, req.user.id, demoOrderId, amount_paise, amountDisplay, booking_type, 'created']);
    res.json({ payment_record_id: paymentId, razorpay_order_id: demoOrderId, amount: amount_paise, key_id: null, mode: 'demo' });
});

// POST /api/payments/verify — verify Razorpay signature & confirm booking
app.post('/api/payments/verify', auth, async (req, res) => {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature,
            payment_record_id, booking_type, booking_data } = req.body;

    // Signature check — skip for demo mode payments
    const isDemo = razorpay_order_id?.startsWith('demo_order_') || razorpay_payment_id?.startsWith('pay_demo_');
    if (!isDemo && process.env.RAZORPAY_KEY_SECRET) {
        const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(razorpay_order_id + '|' + razorpay_payment_id).digest('hex');
        if (expected !== razorpay_signature) {
            await db.query('UPDATE payments SET status="failed" WHERE id=?', [payment_record_id]);
            return res.status(400).json({ error: 'Payment verification failed — invalid signature' });
        }
    }

    try {
        // Mark payment as paid
        await db.query('UPDATE payments SET razorpay_payment_id=?,razorpay_signature=?,status="paid",payment_method=? WHERE id=?',
            [razorpay_payment_id, razorpay_signature||'demo', isDemo?'demo':'razorpay', payment_record_id]);

        let bookingId;

        if (booking_type === 'venue') {
            const { owner_id, book_date, slots, hour_from, hour_to, total_amount, deposit_amount } = booking_data;
            bookingId = uuidv4();
            await db.query(`INSERT INTO venue_bookings (id,client_id,owner_id,payment_id,book_date,slots,hour_from,hour_to,total_amount,deposit_amount,status)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
                [bookingId, req.user.id, owner_id, payment_record_id, book_date,
                 JSON.stringify(slots), hour_from, hour_to, total_amount||0, deposit_amount||0, 'confirmed']);
        }

        if (booking_type === 'meeting') {
            const { manager_id, meet_date, slot_start_min, slot_end_min, slot_label } = booking_data;
            bookingId = uuidv4();
            const meetLink = 'https://meet.ead.in/room/' + Math.random().toString(36).substring(2,8).toUpperCase();
            await db.query(`INSERT INTO meeting_bookings (id,client_id,manager_id,payment_id,meet_date,slot_start_min,slot_end_min,slot_label,meet_link,status)
                VALUES (?,?,?,?,?,?,?,?,?,?)`,
                [bookingId, req.user.id, manager_id, payment_record_id,
                 meet_date, slot_start_min, slot_end_min, slot_label, meetLink, 'confirmed']);
        }

        res.json({ success: true, booking_id: bookingId, message: 'Booking confirmed!' });
    } catch (err) {
        console.error('Booking confirm error:', err.message);
        res.status(500).json({ error: 'Payment verified but booking save failed — contact support' });
    }
});

// POST /api/payments/webhook — Razorpay server webhook
app.post('/api/payments/webhook', async (req, res) => {
    const sig  = req.headers['x-razorpay-signature'];
    const body = req.body;
    if (process.env.RAZORPAY_KEY_SECRET) {
        const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(body).digest('hex');
        if (expected !== sig) return res.status(400).send('Bad signature');
    }
    try {
        const event  = JSON.parse(body.toString());
        const entity = event.payload?.payment?.entity;
        if (event.event === 'payment.captured' && entity)
            await db.query('UPDATE payments SET status="paid",razorpay_payment_id=? WHERE razorpay_order_id=?',
                [entity.id, entity.order_id]);
        if (event.event === 'payment.failed' && entity)
            await db.query('UPDATE payments SET status="failed" WHERE razorpay_order_id=?', [entity.order_id]);
        res.json({ ok: true });
    } catch (err) { res.status(500).send('Webhook error'); }
});

// GET /api/payments/my-bookings
app.get('/api/payments/my-bookings', auth, async (req, res) => {
    try {
        if (req.user.role === 'client') {
            const [venues] = await db.query(`
                SELECT vb.*, u.name AS owner_name, p.venue_name, p.city
                FROM venue_bookings vb
                JOIN users u ON u.id=vb.owner_id
                LEFT JOIN profiles p ON p.user_id=vb.owner_id
                WHERE vb.client_id=? AND vb.status='confirmed'
                ORDER BY vb.book_date DESC`, [req.user.id]);
            const [meetings] = await db.query(`
                SELECT mb.*, u.name AS manager_name, p.city, p.speciality
                FROM meeting_bookings mb
                JOIN users u ON u.id=mb.manager_id
                LEFT JOIN profiles p ON p.user_id=mb.manager_id
                WHERE mb.client_id=? AND mb.status='confirmed'
                ORDER BY mb.meet_date DESC`, [req.user.id]);
            venues.forEach(v => { if (typeof v.slots==='string') try{v.slots=JSON.parse(v.slots);}catch(_){} });
            return res.json({ venues, meetings });
        }
        if (req.user.role === 'manager') {
            const [meetings] = await db.query(`
                SELECT mb.*, u.name AS client_name, u.phone AS client_phone
                FROM meeting_bookings mb
                JOIN users u ON u.id=mb.client_id
                WHERE mb.manager_id=? AND mb.status='confirmed'
                ORDER BY mb.meet_date ASC`, [req.user.id]);
            return res.json({ meetings });
        }
        if (req.user.role === 'owner') {
            const [venues] = await db.query(`
                SELECT vb.*, u.name AS client_name, u.phone AS client_phone
                FROM venue_bookings vb
                JOIN users u ON u.id=vb.client_id
                WHERE vb.owner_id=? AND vb.status='confirmed'
                ORDER BY vb.book_date ASC`, [req.user.id]);
            venues.forEach(v => { if (typeof v.slots==='string') try{v.slots=JSON.parse(v.slots);}catch(_){} });
            return res.json({ venues });
        }
    } catch (err) {
        console.error('Bookings error:', err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

// ══════════════════════════════════════════════════════════════
//  START SERVER
// ══════════════════════════════════════════════════════════════
app.listen(PORT, () => {
    console.log('');
    console.log('🚀  Events at Your Doorstep API running!');
    console.log('    URL  : http://localhost:' + PORT);
    console.log('    Check: http://localhost:' + PORT + '/api/health');
    console.log('');
});
