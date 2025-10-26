// ========================================================================
// ==  JOKI TUGAS TERPERCAYA - BACKEND SERVER                      ==
// ==  VERSI 2.6: Sistem Chat Freelancer-Customer (Bot Perantara)  ==
// ========================================================================

const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestWaWebVersion,
    downloadMediaMessage // REVISI: Tambahkan ini
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const http = require('http');
const { Server } = require("socket.io");
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const sgMail = require('@sendgrid/mail');
require('dotenv').config();

// Cek krusial: Pastikan variabel environment dari .env sudah termuat
if (!process.env.SENDGRID_API_KEY || !process.env.EMAIL_FROM) {
    console.error('\x1b[31m%s\x1b[0m', 'FATAL ERROR: SENDGRID_API_KEY atau EMAIL_FROM tidak ditemukan.');
    console.error('\x1b[33m%s\x1b[0m', 'Pastikan Anda sudah membuat file .env dan mengisinya dengan benar.');
    process.exit(1); // Hentikan aplikasi jika konfigurasi penting tidak ada
}

// =================================================================
// ==                        PENGATURAN UTAMA                       ==
// =================================================================

const OWNER_JID = '6282322218436@s.whatsapp.net'; // Ganti dengan nomor Admin Utama
const JWT_SECRET = 'a8f5b1e3d7c9a2b4e6f8a0c1b3d5e7f9a2b4c6d8e0f1a3b5c7d9e2f4a6b8c0d1';

// --- PENGATURAN EMAIL (REVISI: Menggunakan SendGrid Web API) ---
sgMail.setApiKey(process.env.SENDGRID_API_KEY);

// --- PATH DATABASE (JSON) ---
const ADMIN_DB_PATH = './admin.json';
const FREELANCERS_DB_PATH = './freelancers.json';
const TASKS_DB_PATH = './tasks.json';
const CHATS_DB_PATH = './chats.json';
const WITHDRAWALS_DB_PATH = './withdrawals.json'; // TAMBAHAN
const ARTICLES_DB_PATH = './articles.json'; // TAMBAHAN
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
const logger = pino({ level: 'info' });

// =================================================================
// ==                     SERVER WEB EXPRESS.JS                     ==
// =================================================================
const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: "*" }
});
const PORT = process.env.PORT || 8181;

app.use(cors());
app.use(express.json());
app.use(express.static('public'));
app.use('/uploads', express.static(UPLOADS_DIR));

app.use((req, res, next) => {
    logger.info(`[WEB] Request: ${req.method} ${req.url}`);
    next();
});

global.io = io;
io.on('connection', (socket) => {
  logger.info('[SOCKET] Pengguna baru terhubung:', socket.id);
});

// ========================================================================
// ==                     KONFIGURASI UPLOAD FILE                      ==
// ========================================================================
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        if (!fs.existsSync(UPLOADS_DIR)) {
            fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        }
        cb(null, UPLOADS_DIR);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const extension = path.extname(file.originalname);
        cb(null, file.fieldname + '-' + uniqueSuffix + extension);
    }
});
const upload = multer({ storage: storage });

// ========================================================================
// ==                 FUNGSI UTILITAS & MIDDLEWARE                     ==
// ========================================================================

function loadJSON(filePath, defaultValue = []) {
    try {
        if (fs.existsSync(filePath)) {
            const fileData = fs.readFileSync(filePath, 'utf8');
            return JSON.parse(fileData);
        }
    } catch (error) {
        logger.error(`❌ Gagal memuat atau parse ${filePath}.`, error);
    }
    return defaultValue;
}

function saveJSON(filePath, data) {
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (error) {
        logger.error(`❌ Gagal menyimpan data ke ${filePath}:`, error);
    }
}

function normalizePhoneNumber(phone) {
    if (!phone) return null;
    let number = String(phone).replace(/\D/g, '');
    if (number.startsWith('0')) {
        number = '62' + number.substring(1);
    }
    if (number.startsWith('62') && number.length >= 10 && number.length <= 15) {
        return `${number}@s.whatsapp.net`;
    }
    logger.warn(`[PHONE] Nomor tidak valid: ${phone}`);
    return null;
}

const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token == null) return res.sendStatus(401);

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.sendStatus(403);
        req.user = user;
        next();
    });
};

// ========================================================================
// ==                      API ENDPOINTS - OTENTIKASI                    ==
// ========================================================================

async function sendVerificationEmail(userEmail, otp) {
    const msg = {
        to: userEmail,
        from: `Joki Tugas Terpercaya <${process.env.EMAIL_FROM}>`,
        subject: 'Kode Verifikasi Akun Email Anda',
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6;">
                <h2 style="color: #333;">Kode Verifikasi Akun Anda</h2>
                <p>Halo,</p>
                <p>Terima kasih telah mendaftar. Gunakan kode verifikasi (OTP) di bawah ini untuk mengaktifkan akun Anda:</p>
                <p style="background: #f4f4f4; border-radius: 5px; padding: 10px 15px; font-size: 24px; font-weight: bold; text-align: center; letter-spacing: 2px;">
                    ${otp}
                </p>
                <p>Kode ini hanya berlaku selama 10 menit. Jangan berikan kode ini kepada siapapun.</p>
                <br>
                <p>Terima kasih,<br>Tim Joki Tugas Terpercaya</p>
            </div>
        `
    };
    
    try {
        await sgMail.send(msg);
        logger.info(`[EMAIL] Kode verifikasi berhasil dikirim ke ${userEmail}`);
    }
    catch (error) {
        const detailError = error.response ? JSON.stringify(error.response.body) : error.message;
        logger.error(`[EMAIL GAGAL] Gagal kirim ke ${userEmail}. Detail: ${detailError}`, error);
        throw new Error('Gagal mengirim email verifikasi.');
    }
}

// Registrasi Freelancer
app.post('/api/freelance/register', upload.single('profilePic'), (req, res) => {
    const { name, email, hp, password } = req.body;
    if (!name || !email || !hp || !password || !req.file) {
        return res.status(400).json({ success: false, message: 'Semua kolom dan foto profil wajib diisi.' });
    }
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    if (freelancers.some(f => f.email === email)) {
        return res.status(409).json({ success: false, message: 'Email sudah terdaftar.' });
    }
    const newFreelancer = {
        id: `fr-${Date.now()}`,
        name, email, hp, password,
        profilePicUrl: `/uploads/${req.file.filename}`,
        hpVerified: false,
        emailVerified: false,
        balance: 0 // TAMBAHAN
    };
    freelancers.push(newFreelancer);
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    logger.info(`[REGISTRASI] Freelancer baru berhasil mendaftar: ${email}`);
    res.status(201).json({ success: true, message: 'Registrasi berhasil! Silakan login.' });
});

// Login Freelancer
app.post('/api/freelance/login', (req, res) => {
    const { email, password } = req.body;
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const freelancer = freelancers.find(f => f.email === email && f.password === password);
    if (!freelancer) {
        return res.status(401).json({ success: false, message: 'Email atau password salah.' });
    }
    const userPayload = { id: freelancer.id, email: freelancer.email, name: freelancer.name, role: 'freelancer' };
    const token = jwt.sign(userPayload, JWT_SECRET, { expiresIn: '1d' });
    res.json({ success: true, token, user: { id: freelancer.id, name: freelancer.name, email: freelancer.email, hp: freelancer.hp } });
});

// Endpoint kirim OTP HP
app.post('/api/freelance/send-hp-otp', authenticateToken, (req, res) => {
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userIndex = freelancers.findIndex(f => f.id === req.user.id);
    if (userIndex === -1) return res.sendStatus(404);
    const user = freelancers[userIndex];
    if (user.hpVerified) return res.status(400).json({ message: 'Nomor HP sudah terverifikasi.' });
    const phoneOtp = crypto.randomInt(100000, 999999).toString();
    const otpExpires = Date.now() + 10 * 60 * 1000;
    user.phoneOtp = phoneOtp;
    user.otpExpires = otpExpires;
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    const targetJid = normalizePhoneNumber(user.hp);
    if (global.sock && targetJid) {
        const message = `Kode verifikasi (OTP) Anda untuk Joki Tugas Terpercaya adalah: *${phoneOtp}*.`;
        global.sock.sendMessage(targetJid, { text: message })
            .then(() => {
                logger.info(`[OTP] Mengirim ulang OTP ke ${user.hp}`);
                res.json({ success: true, message: 'Kode OTP telah dikirim ke WhatsApp Anda.' });
            })
            .catch(err => {
                logger.error(`[OTP] Gagal mengirim ulang OTP ke ${user.hp}:`, err);
                res.status(500).json({ message: 'Gagal mengirim OTP ke WhatsApp.' });
            });
    } else {
        const sockStatus = global.sock ? 'Koneksi WA Ada' : 'Koneksi WA (global.sock) BELUM SIAP';
        const jidStatus = targetJid ? 'JID Valid' : 'JID Tidak Valid';
        logger.warn(`[OTP GAGAL] Tidak bisa kirim OTP ke ${user.hp}. Status: ${sockStatus} | Status JID: ${jidStatus}`);
        res.status(503).json({ message: 'Layanan WhatsApp tidak tersedia saat ini.' });
    }
});

// Endpoint kirim OTP Email
app.post('/api/freelance/send-email-otp', authenticateToken, (req, res) => {
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userIndex = freelancers.findIndex(f => f.id === req.user.id);
    if (userIndex === -1) return res.sendStatus(404);
    const user = freelancers[userIndex];
    if (user.emailVerified) return res.status(400).json({ message: 'Email sudah terverifikasi.' });
    const emailOtp = crypto.randomInt(100000, 999999).toString();
    const otpExpires = Date.now() + 10 * 60 * 1000;
    user.emailOtp = emailOtp;
    user.otpExpires = otpExpires;
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    sendVerificationEmail(user.email, emailOtp)
        .then(() => {
            res.json({ success: true, message: 'Kode verifikasi telah dikirim ke email Anda.' });
        })
        .catch(err => {
            res.status(500).json({ message: 'Gagal mengirim email verifikasi.' });
        });
});

// Verifikasi OTP HP
app.post('/api/freelance/verify-hp', authenticateToken, (req, res) => {
    const { otp } = req.body;
    if (!otp) return res.status(400).json({ message: 'OTP wajib diisi.' });
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userIndex = freelancers.findIndex(f => f.id === req.user.id);
    if (userIndex === -1) return res.sendStatus(404);
    const user = freelancers[userIndex];
    if (user.hpVerified) return res.status(400).json({ message: 'Nomor HP sudah terverifikasi.' });
    if (user.phoneOtp !== otp || Date.now() > user.otpExpires) {
        return res.status(400).json({ message: 'Kode OTP salah atau telah kedaluwarsa.' });
    }
    freelancers[userIndex].hpVerified = true;
    delete freelancers[userIndex].phoneOtp;
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    res.json({ success: true, message: 'Verifikasi HP berhasil!' });
});

// Verifikasi Kode Email
app.post('/api/freelance/verify-email', authenticateToken, (req, res) => {
    const { otp } = req.body;
    if (!otp) return res.status(400).json({ message: 'Kode Verifikasi wajib diisi.' });
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userIndex = freelancers.findIndex(f => f.id === req.user.id);
    if (userIndex === -1) return res.sendStatus(404);
    const user = freelancers[userIndex];
    if (user.emailVerified) return res.status(400).json({ message: 'Email sudah terverifikasi.' });
    if (!user.hpVerified) return res.status(403).json({ message: 'Harap verifikasi nomor HP terlebih dahulu.' });
    if (user.emailOtp !== otp || Date.now() > user.otpExpires) {
        return res.status(400).json({ message: 'Kode verifikasi email salah atau telah kedaluwarsa.' });
    }
    freelancers[userIndex].emailVerified = true;
    delete freelancers[userIndex].emailOtp;
    delete freelancers[userIndex].otpExpires;
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    res.json({ success: true, message: 'Verifikasi email berhasil!' });
});

// Login Admin
app.post('/api/admin/login', (req, res) => {
    const { email, password } = req.body;
    if (!fs.existsSync(ADMIN_DB_PATH)) {
        saveJSON(ADMIN_DB_PATH, [{ email: 'admin@joki.com', password: 'admin' }]);
    }
    const admins = loadJSON(ADMIN_DB_PATH);
    const admin = admins.find(a => a.email === email && a.password === password);
    if (admin) {
        const token = jwt.sign({ email: admin.email, role: 'admin' }, JWT_SECRET, { expiresIn: '1d' });
        res.json({ success: true, token });
    } else {
        res.status(401).json({ success: false, message: 'Email atau password admin salah.' });
    }
});

// ========================================================================
// ==                      API ENDPOINTS - TUGAS (TASKS)                 ==
// ========================================================================

app.post('/api/tasks', authenticateToken, upload.single('attachment'), (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { title, fee, deadline, customerPhone, details } = req.body;
    if (!title || !fee || !deadline || !customerPhone || !details) {
        return res.status(400).json({ success: false, message: 'Data tugas tidak lengkap.' });
    }
    const tasks = loadJSON(TASKS_DB_PATH);
    const newTask = {
        id: `task-${Date.now()}`,
        title, fee: parseFloat(fee), deadline, customerPhone,
        customerJid: normalizePhoneNumber(customerPhone),
        details,
        attachmentUrl: req.file ? `/uploads/${req.file.filename}` : null,
        status: 'open',
        createdAt: new Date().toISOString(),
        freelancerId: null,
        freelancerName: null,
    };
    tasks.unshift(newTask);
    saveJSON(TASKS_DB_PATH, tasks);
    res.status(201).json({ success: true, task: newTask });
});

app.get('/api/tasks/all', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    res.json(tasks);
});

app.get('/api/tasks/detail/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const task = tasks.find(t => t.id === req.params.id);
    if (task) {
        res.json(task);
    } else {
        res.status(404).json({ success: false, message: 'Tugas tidak ditemukan.' });
    }
});

app.put('/api/tasks/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { title, fee, deadline, customerPhone, details } = req.body;
    if (!title || !fee || !deadline || !customerPhone || !details) {
        return res.status(400).json({ success: false, message: 'Data tugas tidak lengkap.' });
    }
    const tasks = loadJSON(TASKS_DB_PATH);
    const taskIndex = tasks.findIndex(t => t.id === req.params.id);
    if (taskIndex === -1) {
        return res.status(404).json({ success: false, message: 'Tugas tidak ditemukan.' });
    }
    tasks[taskIndex] = {
        ...tasks[taskIndex],
        title,
        fee: parseFloat(fee),
        deadline,
        customerPhone,
        customerJid: normalizePhoneNumber(customerPhone),
        details,
    };
    saveJSON(TASKS_DB_PATH, tasks);
    res.json({ success: true, message: 'Tugas berhasil diperbarui.', task: tasks[taskIndex] });
});

app.get('/api/tasks', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const openTasks = tasks
        .filter(t => t.status === 'open')
        .map(task => {
            // REVISI: Kurangi 12 jam dari deadline asli untuk freelancer
            const originalDeadline = new Date(task.deadline).getTime();
            const freelancerDeadline = new Date(originalDeadline - (12 * 60 * 60 * 1000));
            return {
                ...task,
                deadline: freelancerDeadline.toISOString() // Kirim deadline yang sudah disesuaikan
            };
        });
    res.json(openTasks);
});

app.post('/api/tasks/:id/claim', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const user = freelancers.find(f => f.id === req.user.id);
    if (!user || !user.hpVerified || !user.emailVerified) {
        return res.status(403).json({ 
            success: false, 
            message: 'Akun Anda belum terverifikasi sepenuhnya. Silakan verifikasi di halaman profil.',
            code: 'ACCOUNT_NOT_VERIFIED'
        });
    }
    const tasks = loadJSON(TASKS_DB_PATH);
    const taskIndex = tasks.findIndex(t => t.id === req.params.id);
    if (taskIndex === -1) {
        return res.status(404).json({ success: false, message: 'Tugas tidak ditemukan.' });
    }
    if (tasks[taskIndex].status !== 'open') {
        return res.status(409).json({ success: false, message: 'Tugas ini sudah diambil.' });
    }
    tasks[taskIndex].status = 'claimed';
    tasks[taskIndex].freelancerId = req.user.id;
    tasks[taskIndex].freelancerName = req.user.name;
    saveJSON(TASKS_DB_PATH, tasks);
    res.json({ success: true, message: 'Tugas berhasil diambil.' });
});

app.get('/api/freelance/mytasks', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const myTasks = tasks
        // REVISI: Hanya tampilkan tugas yang sedang dikerjakan (bukan arsip)
        .filter(t => t.freelancerId === req.user.id && (t.status === 'claimed' || t.status === 'open'))
        .map(task => {
            // REVISI: Kurangi 12 jam
            const originalDeadline = new Date(task.deadline).getTime();
            const freelancerDeadline = new Date(originalDeadline - (12 * 60 * 60 * 1000));
            return {
                ...task,
                deadline: freelancerDeadline.toISOString()
            };
        });
    res.json(myTasks);
});

app.get('/api/freelance/mytasks/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const task = tasks.find(t => t.id === req.params.id);
    if (!task) {
        return res.status(404).json({ success: false, message: 'Tugas tidak ditemukan.' });
    }
    if (task.freelancerId !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke tugas ini.' });
    }
    
    // REVISI: Kurangi 12 jam untuk detail
    const originalDeadline = new Date(task.deadline).getTime();
    const freelancerDeadline = new Date(originalDeadline - (12 * 60 * 60 * 1000));
    
    res.json({
        ...task,
        deadline: freelancerDeadline.toISOString()
    });
});

// Endpoint untuk mengambil chat
app.get('/api/tasks/:id/chats', authenticateToken, (req, res) => {
    // Izin: Freelancer yang bertugas ATAU Admin
    if (req.user.role === 'freelancer') {
        const tasks = loadJSON(TASKS_DB_PATH);
        const task = tasks.find(t => t.id === req.params.id);
        if (!task || task.freelancerId !== req.user.id) {
            return res.status(403).json({ message: 'Akses ditolak.' });
        }
    } else if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Akses ditolak.' });
    }
    
    const allChats = loadJSON(CHATS_DB_PATH);
    const taskChats = allChats.find(c => c.taskId === req.params.id);
    if (taskChats) {
        res.json(taskChats);
    } else {
        res.json({ taskId: req.params.id, chats: [] });
    }
});

// ==      API ENDPOINT BARU: FREELANCER MENGIRIM MEDIA (REVISI)       ==
// ========================================================================
// REVISI: Endpoint '/api/freelance/tasks/:id/send-chat' DIHAPUS.
// Diganti dengan endpoint di bawah yang menangani 'upload' (dari multer)
// 'upload' sudah didefinisikan di 
app.post('/api/freelance/tasks/:id/send-media', authenticateToken, upload.single('media'), async (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);

    const { message } = req.body;
const { id: taskId } = req.params;
    const { id: freelancerId } = req.user;
    const file = req.file;

    // Validasi: Harus ada pesan ATAU file
    if (!message && !file) {
        return res.status(400).json({ success: false, message: 'Pesan atau file tidak boleh kosong.' });
    }

    const tasks 
= loadJSON(TASKS_DB_PATH);
    const task = tasks.find(t => t.id === taskId);

    if (!task || task.freelancerId !== freelancerId) {
        return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke tugas ini.' });
    }

    const customerJid = task.customerJid;
if (!global.sock || !customerJid) {
        return res.status(500).json({ success: false, message: 'Layanan WhatsApp tidak tersedia.' });
}

    try {
        let baileysMessage = {};
        let chatLogData = {};

        if (file) {
            // REVISI: Ada file terlampir
            const publicUrl = `/uploads/${file.filename}`;
            const mimeType = file.mimetype;

            if (mimeType.startsWith('image/')) {
                baileysMessage = {
                    image: { url: path.join(UPLOADS_DIR, file.filename) },
                    caption: message || ''
                };
                chatLogData = { type: 'image', url: publicUrl, caption: message || '' };
            } else {
                // Asumsikan sebagai dokumen
                baileysMessage = {
                    document: { url: path.join(UPLOADS_DIR, file.filename) },
                    mimetype: mimeType,
                    fileName: file.originalname,
                    caption: message || ''
                };
                chatLogData = { type: 'document', url: publicUrl, caption: message || '', filename: file.originalname };
            }
        } else {
            // REVISI: Hanya pesan teks
            baileysMessage = { text: message };
            chatLogData = { type: 'text', content: message };
        }
        
        // 1. Kirim pesan ke pelanggan via bot
        await global.sock.sendMessage(customerJid, baileysMessage);

        // 2. REVISI: JANGAN simpan log di sini.
        // 'handleMessage' akan menangkap ini (fromMe: true) dan menyimpannya.
        
// 3. REVISI: Buat objek chat SEMENTARA
        // Ini HANYA untuk dikirim balik ke frontend agar UI update instan.
        const newChat = {
            from: 'freelancer',
            timestamp: new Date().toISOString(),
            ...chatLogData // Gabungkan data (type, url, content, dll)
        };
            
// 4. Kirim balasan sukses ke frontend
        res.json({ success: true, chat: newChat });
} catch (error) {
        logger.error(`[CHAT GAGAL] Freelancer ${freelancerId} gagal kirim ke ${customerJid}:`, error);
res.status(500).json({ success: false, message: 'Gagal mengirim pesan WhatsApp.' });
    }
});

// ========================================================================
// ==                  API ENDPOINTS - PROFIL FREELANCER                 ==
// ========================================================================

app.get('/api/freelance/profile', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userProfile = freelancers.find(f => f.id === req.user.id);
    if (!userProfile) {
        return res.status(404).json({ message: 'Profil tidak ditemukan.' });
    }
    const { password, phoneOtp, emailOtp, otpExpires, ...profileData } = userProfile;
    res.json(profileData);
});

app.put('/api/freelance/profile', authenticateToken, upload.single('profilePic'), (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    const { name, hp, password } = req.body;
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userIndex = freelancers.findIndex(f => f.id === req.user.id);
    if (userIndex === -1) {
        return res.status(404).json({ message: 'Profil tidak ditemukan.' });
    }
    const user = freelancers[userIndex];
    user.name = name || user.name;
    
    if (hp && user.hp !== hp) {
        user.hp = hp;
        user.hpVerified = false;
        delete user.phoneOtp;
        delete user.otpExpires;
    }
    if (password) {
        user.password = password;
    }
    if (req.file) {
        user.profilePicUrl = `/uploads/${req.file.filename}`;
    }
    freelancers[userIndex] = user;
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    const { password: _, ...updatedUser } = user;
    res.json({ success: true, message: 'Profil berhasil diperbarui.', user: updatedUser });
});

// ========================================================================
// ==          API ENDPOINTS - FITUR BARU (ADMIN & FREELANCER)         ==
// ========================================================================

// ADMIN: Tandai Selesai, Tarik, Arsip
app.post('/api/admin/tasks/:id/complete', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    const tasks = loadJSON(TASKS_DB_PATH);
    const taskIndex = tasks.findIndex(t => t.id === req.params.id);
    if (taskIndex === -1) return res.status(404).json({ message: 'Tugas tidak ditemukan.' });
    
    const task = tasks[taskIndex];
    if (task.status !== 'claimed' || !task.freelancerId) {
        return res.status(400).json({ message: 'Hanya tugas yang sudah diambil yang bisa diselesaikan.' });
    }
    
    // 1. Update status tugas
    tasks[taskIndex].status = 'archived'; // Langsung arsip
    tasks[taskIndex].updatedAt = new Date().toISOString();
    saveJSON(TASKS_DB_PATH, tasks);
    
    // 2. Tambah saldo freelancer
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const freelancerIndex = freelancers.findIndex(f => f.id === task.freelancerId);
    if (freelancerIndex !== -1) {
        freelancers[freelancerIndex].balance = (freelancers[freelancerIndex].balance || 0) + task.fee;
        saveJSON(FREELANCERS_DB_PATH, freelancers);
    } else {
        logger.warn(`[COMPLETE] Freelancer ${task.freelancerId} tidak ditemukan untuk tugas ${task.id}`);
    }
    
    res.json({ success: true, message: 'Tugas diarsip dan saldo freelancer ditambah.' });
});

app.post('/api/admin/tasks/:id/withdraw', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const taskIndex = tasks.findIndex(t => t.id === req.params.id);
    if (taskIndex === -1) return res.status(404).json({ message: 'Tugas tidak ditemukan.' });

    tasks[taskIndex].status = 'open'; // Kembalikan ke publik
    tasks[taskIndex].freelancerId = null;
    tasks[taskIndex].freelancerName = null;
    tasks[taskIndex].updatedAt = new Date().toISOString();
    saveJSON(TASKS_DB_PATH, tasks);
    
    res.json({ success: true, message: 'Tugas ditarik dan dikembalikan ke publik.' });
});

app.get('/api/admin/tasks/archived', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const archivedTasks = tasks.filter(t => t.status === 'archived');
    res.json(archivedTasks);
});

app.post('/api/admin/tasks/:id/reactivate', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const tasks = loadJSON(TASKS_DB_PATH);
    const taskIndex = tasks.findIndex(t => t.id === req.params.id);
    if (taskIndex === -1) return res.status(404).json({ message: 'Tugas tidak ditemukan.' });

    // Cek saldo freelancer, jika re-aktivasi, saldo harus dikurangi
    const task = tasks[taskIndex];
    if (task.freelancerId) {
        const freelancers = loadJSON(FREELANCERS_DB_PATH);
        const freelancerIndex = freelancers.findIndex(f => f.id === task.freelancerId);
        if (freelancerIndex !== -1) {
            freelancers[freelancerIndex].balance = (freelancers[freelancerIndex].balance || 0) - task.fee;
            saveJSON(FREELANCERS_DB_PATH, freelancers);
        }
    }
    
    tasks[taskIndex].status = 'open';
    tasks[taskIndex].freelancerId = null;
    tasks[taskIndex].freelancerName = null;
    tasks[taskIndex].updatedAt = new Date().toISOString();
    saveJSON(TASKS_DB_PATH, tasks);
    
    res.json({ success: true, message: 'Tugas diaktifkan kembali dan saldo (jika ada) telah ditarik.' });
});

// FREELANCER: Pendapatan & Penarikan
app.get('/api/freelance/earnings', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const user = freelancers.find(f => f.id === req.user.id);
    if (!user) return res.status(404).json({ message: 'User tidak ditemukan.' });
    
    const tasks = loadJSON(TASKS_DB_PATH);
    const history = tasks.filter(t => t.freelancerId === req.user.id && t.status === 'archived');
    
    res.json({
        balance: user.balance || 0,
        history: history
    });
});

app.post('/api/freelance/withdraw', authenticateToken, (req, res) => {
    if (req.user.role !== 'freelancer') return res.sendStatus(403);
    
    const { amount, bank, account } = req.body;
    if (!amount || !bank || !account || amount < 50000) {
        return res.status(400).json({ message: 'Data tidak lengkap atau jumlah kurang dari minimum (Rp 50.000).' });
    }
    
    const freelancers = loadJSON(FREELANCERS_DB_PATH);
    const userIndex = freelancers.findIndex(f => f.id === req.user.id);
    if (userIndex === -1) return res.status(404).json({ message: 'User tidak ditemukan.' });
    
    const user = freelancers[userIndex];
    if ((user.balance || 0) < amount) {
        return res.status(400).json({ message: 'Saldo tidak mencukupi.' });
    }
    
    // 1. Potong saldo freelancer
    freelancers[userIndex].balance -= amount;
    saveJSON(FREELANCERS_DB_PATH, freelancers);
    
    // 2. Buat catatan penarikan
    const withdrawals = loadJSON(WITHDRAWALS_DB_PATH);
    const fee = amount * 0.10; // Biaya admin 10%
    const amountToTransfer = amount - fee;
    
    const newRequest = {
        id: `wd-${Date.now()}`,
        freelancerId: user.id,
        freelancerName: user.name,
        amount,
        bank,
        account,
        fee,
        amountToTransfer,
        status: 'pending',
        requestedAt: new Date().toISOString()
    };
    withdrawals.unshift(newRequest);
    saveJSON(WITHDRAWALS_DB_PATH, withdrawals);
    
    // 3. Kirim email notifikasi ke Admin (Asumsi ADMIN_EMAIL ada di .env)
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@joki.com'; // Ganti dengan email admin
    const msg = {
        to: adminEmail,
        from: `Sistem Joki Tugas <${process.env.EMAIL_FROM}>`,
        subject: 'Permintaan Penarikan Dana Baru!',
        html: `
            <h3>Ada permintaan penarikan dana baru:</h3>
            <p><strong>Freelancer:</strong> ${user.name} (${user.email})</p>
            <p><strong>Jumlah:</strong> Rp ${new Intl.NumberFormat('id-ID').format(amount)}</p>
            <p><strong>Tujuan:</strong> ${bank} - ${account}</p>
            <p><strong>Jumlah (setelah fee 10%):</strong> Rp ${new Intl.NumberFormat('id-ID').format(amountToTransfer)}</p>
            <p>Silakan proses di Dashboard Admin.</p>
        `
    };
    
    sgMail.send(msg)
        .then(() => logger.info(`[WITHDRAW] Email notifikasi dikirim ke ${adminEmail}`))
        .catch(err => logger.error('[WITHDRAW] Gagal kirim email notifikasi:', err));
        
    res.json({ success: true, message: 'Permintaan penarikan berhasil diajukan.' });
});

// ADMIN: Kelola Penarikan
app.get('/api/admin/withdrawals', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const withdrawals = loadJSON(WITHDRAWALS_DB_PATH);
    res.json(withdrawals);
});

app.post('/api/admin/withdrawals/:id/complete', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const withdrawals = loadJSON(WITHDRAWALS_DB_PATH);
    const reqIndex = withdrawals.findIndex(w => w.id === req.params.id);
    if (reqIndex === -1) return res.status(404).json({ message: 'Permintaan tidak ditemukan.' });
    
    withdrawals[reqIndex].status = 'completed';
    withdrawals[reqIndex].completedAt = new Date().toISOString();
    saveJSON(WITHDRAWALS_DB_PATH, withdrawals);
    
    res.json({ success: true, message: 'Status penarikan diperbarui.' });
});

// ARTIKEL (Bantuan)
app.post('/api/admin/articles', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { title, content } = req.body;
    if (!title || !content) return res.status(400).json({ message: 'Judul dan Konten wajib diisi.' });
    
    const articles = loadJSON(ARTICLES_DB_PATH);
    const newArticle = {
        id: `art-${Date.now()}`,
        title,
        content,
        createdAt: new Date().toISOString()
    };
    articles.unshift(newArticle);
    saveJSON(ARTICLES_DB_PATH, articles);
    res.status(201).json(newArticle);
});

app.get('/api/articles', (req, res) => {
    // Endpoint publik, tidak perlu token
    const articles = loadJSON(ARTICLES_DB_PATH);
    res.json(articles);
});

app.put('/api/admin/articles/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { title, content } = req.body;
    const articles = loadJSON(ARTICLES_DB_PATH);
    const artIndex = articles.findIndex(a => a.id === req.params.id);
    if (artIndex === -1) return res.status(404).json({ message: 'Artikel tidak ditemukan.' });
    
    articles[artIndex].title = title;
    articles[artIndex].content = content;
    articles[artIndex].updatedAt = new Date().toISOString();
    saveJSON(ARTICLES_DB_PATH, articles);
    res.json(articles[artIndex]);
});

app.delete('/api/admin/articles/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    let articles = loadJSON(ARTICLES_DB_PATH);
    articles = articles.filter(a => a.id !== req.params.id);
    saveJSON(ARTICLES_DB_PATH, articles);
    res.json({ success: true, message: 'Artikel dihapus.' });
});

// =================================================================
// ==                 KONEKSI & LOGIKA BOT WA (REVISI)            ==
// =================================================================
let isConnecting = false;
async function connectToWhatsApp() {
    if (isConnecting) return;
    isConnecting = true;
    logger.info('--> 🔄 Memulai koneksi ke WhatsApp...');
    try {
        if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        const { state, saveCreds } = await useMultiFileAuthState('baileys_auth_info');
        const { version } = await fetchLatestWaWebVersion();
        logger.info(`--> Menggunakan WA v${version.join('.')}`);
        const sock = makeWASocket({
            version,
            logger: pino({ level: 'silent' }),
            auth: state,
            printQRInTerminal: true
        });

        sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect, qr } = update;
            if (qr) {
                logger.info('📲 Silakan scan QR code:');
                qrcode.generate(qr, { small: true });
            }
            if (connection === 'close') {
                isConnecting = false;
                const reason = lastDisconnect?.error?.output?.statusCode;
                logger.error(`❌ Koneksi terputus: ${reason}`);
                if (reason !== DisconnectReason.loggedOut) {
                    setTimeout(connectToWhatsApp, 15000);
                } else {
                    logger.error('❌ Sesi tidak valid. Hapus folder "baileys_auth_info" dan restart.');
                    process.exit(1);
                }
            } else if (connection === 'open') {
                logger.info('✅ Bot berhasil terhubung ke WhatsApp!');
                isConnecting = false;
            }
        });

        sock.ev.on('creds.update', saveCreds);
        sock.ev.on('messages.upsert', async (m) => {
            const msg = m.messages[0];
            // REVISI: Hapus '|| msg.key.fromMe'.
            // Biarkan handleMessage yang memproses SEMUA pesan.
            if (!msg || !msg.message) return;
            await handleMessage(sock, msg);
        });
global.sock = sock;
    } catch (err) {
        logger.error('🔥 Error saat koneksi ke WhatsApp:', err);
        isConnecting = false;
    }
}

// REVISI TOTAL: Logika penanganan pesan (Sekarang handle Media)
async function handleMessage(sock, msg) {
    const customerJid = msg.key.remoteJid;
if (customerJid.endsWith('@g.us')) return; // Abaikan grup

    // REVISI: Cari tugas berdasarkan JID pelanggan
    const tasks = loadJSON(TASKS_DB_PATH);
const relatedTask = tasks.find(t => t.customerJid === customerJid);

    if (!relatedTask) {
// Jika JID pengirim tidak terkait dengan tugas manapun, abaikan.
        return;
    }

    const senderRole = msg.key.fromMe ? 'freelancer' : 'customer';
    let chatLogData = null;
let messageType = 'unknown';

    try {
        // --- 1. Deteksi Tipe Pesan ---
        const msgContent = msg.message;
        let textContent = msgContent?.conversation || msgContent?.extendedTextMessage?.text || '';
        let mediaMsg = msgContent?.imageMessage || msgContent?.documentMessage || msgContent?.videoMessage;
        
        // Ambil caption dari media
        const caption = mediaMsg?.caption || '';
        if (caption && !textContent) {
            textContent = caption;
        }

        if (mediaMsg) {
            // --- 2. Handle Media ---
            // Cek tipe media spesifik
            if (msgContent.imageMessage) messageType = 'image';
            else if (msgContent.documentMessage) messageType = 'document';
            else if (msgContent.videoMessage) messageType = 'video'; // Video akan diperlakukan sbg dokumen

            // Unduh media
            logger.info(`[CHAT] Mengunduh ${messageType} from ${senderRole}...`);
            const buffer = await downloadMediaMessage(msg, 'buffer');
            
            // Buat nama file unik
            const extension = mediaMsg.mimetype.split('/')[1].split(';')[0];
            const filename = `media-${Date.now()}-${Math.round(Math.random() * 1E9)}.${extension}`;
            const savePath = path.join(UPLOADS_DIR, filename);
            
            // Simpan file
            fs.writeFileSync(savePath, buffer);
            const publicUrl = `/uploads/${filename}`;
            
            if (messageType === 'image') {
                chatLogData = { type: 'image', url: publicUrl, caption: textContent };
            } else {
                // Perlakukan video dan lainnya sebagai 'document'
                chatLogData = { type: 'document', url: publicUrl, caption: textContent, filename: mediaMsg.fileName || filename };
            }
            
        } else if (textContent) {
            // --- 3. Handle Teks ---
            messageType = 'text';
            chatLogData = { type: 'text', content: textContent };
        }

        // --- 4. Simpan ke Log ---
        if (chatLogData) {
logger.info(`[CHAT] Pesan ${messageType} dari ${senderRole} untuk tugas ${relatedTask.id}`);
            // REVISI: logChatMessage sekarang menerima objek data
            logChatMessage(relatedTask.id, senderRole, chatLogData);
}
    } catch (error) {
        logger.error(`[CHAT GAGAL] Gagal memproses pesan ${messageType} dari ${senderRole}:`, error);
    }
}

// REVISI: Fungsi log sekarang menyimpan objek data (teks/media) & menyiarkan
function logChatMessage(taskId, from, chatData) {
    const allChats = loadJSON(CHATS_DB_PATH);
let taskChat = allChats.find(c => c.taskId === taskId);

    if (!taskChat) {
        taskChat = { taskId, chats: [] };
allChats.push(taskChat);
    }

    // REVISI: Buat objek chat baru dengan struktur data (type, content, url, dll)
    const newChat = {
        from: from,
        timestamp: new Date().toISOString(),
        ...chatData // Gabungkan data: {type: 'text', content: '...'} atau {type: 'image', ...}
    };
taskChat.chats.push(newChat);
    saveJSON(CHATS_DB_PATH, allChats);

    // Siarkan pesan baru ke semua klien (frontend)
    // Frontend akan menangkap ini dan menambahkannya ke modal chat jika sedang dibuka
    io.emit('new-chat', { taskId, chat: newChat });
// REVISI: Blok if(global.sock && from === 'customer') (forward ke admin) DIHAPUS.

    return newChat;
// Kembalikan objek chat baru
}


app.get(/^(?!\/socket\.io\/).*$/, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

httpServer.listen(PORT, () => {
    logger.info(`🌐 Server web Joki Tugas berjalan di http://localhost:${PORT}`);
    connectToWhatsApp();
});

