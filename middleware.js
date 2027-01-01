// El proyecto guarda el archivo de entorno como `glauncher-api.env`, no como
// `.env`: dotenv.config() sin ruta no cargaba nada y el backend arrancaba sin
// Supabase ni credenciales OAuth.
const rutaEnvPropia = require('path').join(__dirname, 'glauncher-api.env');
const rutaEnvClasica = require('path').join(__dirname, '.env');
require('dotenv').config({
    path: require('fs').existsSync(rutaEnvPropia) ? rutaEnvPropia : rutaEnvClasica
});
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const sharp = require('sharp');
const path = require('path');
const fs = require('fs');
const { createClient: createMariaClient } = require('./db');
const { createClient: createSupabaseClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const Pusher = require('pusher');
const nodemailer = require('nodemailer');

const app = express();
app.use(cors());
app.use(express.json({ limit: '7mb' }));

const JWT_SECRET = process.env.JWT_SECRET || process.env.SECRET_KEY || 'secret_key_dev';
const SALT_ROUNDS = 10;

// --- Configuración Nodemailer / Email HTTP para Envíos de Correo Gmail ---
// Nota: en instancias gratuitas de Render el tráfico saliente a los puertos SMTP
// (25/465/587) está bloqueado y la conexión termina en "Connection timeout".
// Soporta tanto SMTP directo como API HTTP (Brevo / Resend / Webhook) por puerto 443 sin bloqueos.
const emailTransporter = (process.env.GMAIL_USER && process.env.GMAIL_APP_PASS)
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: process.env.GMAIL_USER,
            pass: process.env.GMAIL_APP_PASS
        },
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000
    })
    : null;

// Caché en memoria para Códigos OTP de Verificación (con expiración de 10 min)
const emailOtpStore = new Map(); // key: email, value: { code, username, userId, expiresAt }
const recoveryOtpStore = new Map(); // key: username, value: { code, email, expiresAt }

// Función de despacho de correo con plantilla Gamer Neón Ultra Premium de GLauncher e imágenes incrustadas (CID)
async function sendGLauncherVerificationEmail(targetEmail, code, subject, title, description) {
    if (!emailTransporter) {
        console.warn(`[GLauncher Mailer] Simulación de correo para ${targetEmail}: CÓDIGO [${code}] (Configura GMAIL_USER y GMAIL_APP_PASS en Render para envío real).`);
        return true;
    }

    const logoPath = path.join(__dirname, 'glauncher_logo.png');
    const titlePath = path.join(__dirname, 'minecraft_title.png');
    const attachments = [];

    let logoImgTag = `<span style="font-size: 26px; font-weight: 900; letter-spacing: 2px; color: #00f3ff; text-shadow: 0 0 12px rgba(0, 243, 255, 0.6); font-family: 'Segoe UI', sans-serif;">GLAUNCHER</span>`;
    let titleImgTag = ``;

    if (fs.existsSync(logoPath)) {
        attachments.push({
            filename: 'glauncher_logo.png',
            path: logoPath,
            cid: 'glauncher_logo'
        });
        logoImgTag = `<img src="cid:glauncher_logo" alt="Logo de GLauncher" width="68" height="68" style="display: block; margin: 0 auto; filter: drop-shadow(0 0 12px rgba(0, 243, 255, 0.5));">`;
    }

    if (fs.existsSync(titlePath)) {
        attachments.push({
            filename: 'minecraft_title.png',
            path: titlePath,
            cid: 'minecraft_title'
        });
        titleImgTag = `<img src="cid:minecraft_title" alt="Título GLauncher" width="160" style="display: block; margin: 10px auto 0 auto; filter: drop-shadow(0 0 8px rgba(0,0,0,0.8));">`;
    }

    const htmlContent = `
    <!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${subject}</title>
    </head>
    <body style="margin: 0; padding: 0; background-color: #080b11; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
        <table border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #080b11; padding: 40px 15px;">
            <tr>
                <td align="center">
                    <!-- Contenedor Principal Estilo Tarjeta Gamer -->
                    <table border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 540px; background: linear-gradient(145deg, #0f1523 0%, #0a0d16 100%); border: 1px solid rgba(0, 243, 255, 0.28); border-radius: 20px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.8), 0 0 30px rgba(0, 243, 255, 0.12); overflow: hidden;">
                        
                        <!-- Barra Superior Neón -->
                        <tr>
                            <td height="4" style="background: linear-gradient(90deg, #00f3ff 0%, #ff00ff 50%, #39ff14 100%);"></td>
                        </tr>

                        <!-- Header con Logo y Branding Oficial de GLauncher -->
                        <tr>
                            <td align="center" style="padding: 35px 25px 20px 25px;">
                                <table border="0" cellpadding="0" cellspacing="0">
                                    <tr>
                                        <td align="center">
                                            <div style="background: rgba(0, 243, 255, 0.08); border: 1px solid rgba(0, 243, 255, 0.25); border-radius: 18px; padding: 14px 22px; display: inline-block; margin-bottom: 12px; box-shadow: 0 0 20px rgba(0, 243, 255, 0.15);">
                                                ${logoImgTag}
                                                ${titleImgTag}
                                            </div>
                                            <p style="margin: 8px 0 0 0; color: #94a3b8; font-size: 13px; font-weight: 500; letter-spacing: 1.5px; text-transform: uppercase;">SISTEMA OFICIAL DE SEGURIDAD</p>
                                        </td>
                                    </tr>
                                </table>
                            </td>
                        </tr>

                        <!-- Cuerpo del Mensaje -->
                        <tr>
                            <td style="padding: 10px 35px 25px 35px;">
                                <div style="background: rgba(18, 24, 38, 0.8); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 16px; padding: 30px 25px; text-align: center;">
                                    
                                    <div style="width: 52px; height: 52px; background: rgba(0, 243, 255, 0.12); border-radius: 50%; border: 1px solid rgba(0, 243, 255, 0.35); margin: 0 auto 18px auto; text-align: center; line-height: 52px;">
                                        <span style="font-size: 24px;">🛡️</span>
                                    </div>

                                    <h2 style="margin: 0 0 12px 0; color: #ffffff; font-size: 22px; font-weight: 700;">${title}</h2>
                                    <p style="margin: 0 0 25px 0; color: #cbd5e1; font-size: 14px; line-height: 1.6;">${description}</p>

                                    <!-- Caja Neón de Código OTP -->
                                    <table border="0" cellpadding="0" cellspacing="0" align="center" style="margin: 0 auto 25px auto;">
                                        <tr>
                                            <td align="center" style="background: linear-gradient(135deg, rgba(0, 243, 255, 0.15) 0%, rgba(255, 0, 255, 0.15) 100%); border: 2px dashed #00f3ff; border-radius: 12px; padding: 18px 32px; box-shadow: 0 0 25px rgba(0, 243, 255, 0.25);">
                                                <span style="font-family: 'Courier New', Courier, monospace; font-size: 38px; font-weight: 900; letter-spacing: 10px; color: #ffffff; text-shadow: 0 0 15px #00f3ff, 0 0 25px #00f3ff; display: block; margin-left: 10px;">${code}</span>
                                            </td>
                                        </tr>
                                    </table>

                                    <!-- Medidor de validez / Alerta -->
                                    <table border="0" cellpadding="0" cellspacing="0" width="100%" style="background: rgba(0, 0, 0, 0.35); border-radius: 10px; padding: 12px;">
                                        <tr>
                                            <td align="center">
                                                <p style="margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.5;">
                                                    ⏳ <strong style="color: #ff00ff;">Expira en 10 minutos</strong>. Si tú no solicitaste este código, tu cuenta sigue segura y puedes ignorar este correo.
                                                </p>
                                            </td>
                                        </tr>
                                    </table>

                                </div>
                            </td>
                        </tr>

                        <!-- Características y Enlaces de Confianza -->
                        <tr>
                            <td style="padding: 0 35px 25px 35px;">
                                <table border="0" cellpadding="0" cellspacing="0" width="100%">
                                    <tr>
                                        <td align="center" style="color: #64748b; font-size: 12px;">
                                            <span>🔒 Conexión Cifrada SSL</span> &bull; 
                                            <span>⚡ Entrega Inmediata</span> &bull; 
                                            <span>🎮 GLauncher 2026</span>
                                        </td>
                                    </tr>
                                </table>
                            </td>
                        </tr>

                        <!-- Footer -->
                        <tr>
                            <td align="center" style="padding: 20px 25px; background: rgba(8, 11, 17, 0.7); border-top: 1px solid rgba(255, 255, 255, 0.05);">
                                <p style="margin: 0 0 6px 0; color: #64748b; font-size: 12px;">
                                    Este es un mensaje automático de seguridad generado por los servidores de GLauncher.
                                </p>
                                <p style="margin: 0; color: #475569; font-size: 11px;">
                                    &copy; 2026 GLauncher Inc. Todos los derechos reservados.
                                </p>
                            </td>
                        </tr>

                    </table>
                </td>
            </tr>
        </table>
    </body>
    </html>
    `;

    // 1. Si se configuró Google Apps Script Webhook (HTTPS Puerto 443 - Directo con Gmail y sin bloqueos regionales)
    if (process.env.GOOGLE_MAIL_WEBHOOK) {
        try {
            const googleRes = await fetch(process.env.GOOGLE_MAIL_WEBHOOK, {
                method: 'POST',
                redirect: 'follow',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    to: targetEmail,
                    subject: `[GLauncher] ${subject}`,
                    html: htmlContent
                })
            });

            const resText = await googleRes.text().catch(() => '');
            if (googleRes.ok && (resText.includes('OK') || resText.includes('success'))) {
                console.log(`[GLauncher Mailer] Correo enviado exitosamente vía Google Apps Script Webhook a ${targetEmail}`);
                return true;
            } else {
                console.warn('[GLauncher Mailer] Respuesta Google Apps Script:', resText.slice(0, 300));
            }
        } catch (gasErr) {
            console.warn('[GLauncher Mailer] Excepción al invocar Google Apps Script:', gasErr.message);
        }
    }

    // 2. Si se configuró API Key de Brevo (HTTPS Puerto 443)
    if (process.env.BREVO_API_KEY) {
        try {
            const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
                method: 'POST',
                headers: {
                    'accept': 'application/json',
                    'api-key': process.env.BREVO_API_KEY,
                    'content-type': 'application/json'
                },
                body: JSON.stringify({
                    sender: {
                        name: 'GLauncher Seguridad',
                        email: process.env.GMAIL_USER || 'no-reply@glauncher.net'
                    },
                    to: [{ email: targetEmail }],
                    subject: `[GLauncher] ${subject}`,
                    htmlContent: htmlContent
                })
            });

            if (brevoRes.ok) {
                console.log(`[GLauncher Mailer] Correo enviado vía Brevo HTTPS API a ${targetEmail}`);
                return true;
            } else {
                const brevoErr = await brevoRes.json().catch(() => ({}));
                console.warn('[GLauncher Mailer] Error de Brevo API:', brevoErr);
            }
        } catch (apiErr) {
            console.warn('[GLauncher Mailer] Excepción al invocar Brevo API:', apiErr.message);
        }
    }

    // Si se configuró API Key de Resend (HTTPS Puerto 443)
    if (process.env.RESEND_API_KEY) {
        try {
            const resendRes = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    from: process.env.RESEND_FROM || 'GLauncher <onboarding@resend.dev>',
                    to: [targetEmail],
                    subject: `[GLauncher] ${subject}`,
                    html: htmlContent
                })
            });

            if (resendRes.ok) {
                console.log(`[GLauncher Mailer] Correo enviado vía Resend HTTPS API a ${targetEmail}`);
                return true;
            } else {
                const resendErr = await resendRes.json().catch(() => ({}));
                console.warn('[GLauncher Mailer] Error de Resend API:', resendErr);
            }
        } catch (apiErr) {
            console.warn('[GLauncher Mailer] Excepción al invocar Resend API:', apiErr.message);
        }
    }

    if (!emailTransporter) {
        console.warn(`[GLauncher Mailer] Simulación de correo para ${targetEmail}: CÓDIGO [${code}]`);
        return true;
    }

    try {
        await emailTransporter.sendMail({
            from: `"GLauncher Seguridad" <${process.env.GMAIL_USER}>`,
            to: targetEmail,
            subject: `[GLauncher] ${subject}`,
            html: htmlContent,
            attachments: attachments
        });
        console.log(`[GLauncher Mailer] Correo enviado vía SMTP a ${targetEmail}`);
        return true;
    } catch (smtpErr) {
        console.error(`[GLauncher Mailer] Error SMTP (${smtpErr.code || smtpErr.message}). En Render Free Tier los puertos SMTP están bloqueados.`);
        console.warn(`[GLauncher Mailer] CÓDIGO OTP DE SEGURIDAD PARA [${targetEmail}]: [${code}]`);
        // No arrojamos para no tumbar la petición si estamos en entorno de prueba o bloqueo de firewall
        return true;
    }
}

// --- Base de datos dual: MariaDB (cuando existe DB_HOST) o Supabase (Render / fallback) ---
// Se conserva el nombre `supabase` / `supabaseAdmin` para no tocar las consultas.
const supabaseUrl = process.env.SUPABASE_URL || 'https://ouqpeojilykkrmatijxp.supabase.co';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im91cXBlb2ppbHlra3JtYXRpanhwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk5OTc3NjgsImV4cCI6MjA4NTU3Mzc2OH0.cI5AV0N-F1B2tqvBUKgOz0T2XCF3i56K23spLb3sHHY';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const panelUrl = (process.env.PANEL_URL || 'https://canaima.tail824195.ts.net').replace(/\/+$/, '');
const useMariaDb = Boolean(process.env.DB_HOST && String(process.env.DB_HOST).trim());
const DB_MODE = useMariaDb ? 'mariadb' : 'supabase';

let supabase;
let supabaseAdmin;

if (useMariaDb) {
    supabase = createMariaClient({
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        panelUrl,
        panelApiKey: process.env.PANEL_API_KEY,
    });
    supabaseAdmin = supabase;
    console.log(
        `[DB] Modo MariaDB -> ${process.env.DB_HOST}:${process.env.DB_PORT || 3306}/` +
        `${process.env.DB_NAME || 'glauncher'} · medios en ${panelUrl}`
    );

    // Asegurar columna banner_url en MariaDB (idempotente; no bloquea el arranque)
    if (supabase.pool) {
        supabase.pool
            .query('ALTER TABLE users ADD COLUMN IF NOT EXISTS `banner_url` LONGTEXT NULL')
            .then(() => console.log('[DB] Columna users.banner_url lista.'))
            .catch(err => console.warn('[DB] No se pudo verificar users.banner_url:', err.message));
    }
} else {
    supabase = createSupabaseClient(supabaseUrl, supabaseAnonKey);
    supabaseAdmin = supabaseServiceKey
        ? createSupabaseClient(supabaseUrl, supabaseServiceKey, {
            auth: { autoRefreshToken: false, persistSession: false }
        })
        : null;
    console.log(`[DB] Modo Supabase -> ${supabaseUrl} (admin: ${supabaseAdmin ? 'sí' : 'falta SUPABASE_SERVICE_ROLE_KEY'})`);
    if (!supabaseAdmin) {
        console.warn(
            '[Auth] Falta SUPABASE_SERVICE_ROLE_KEY: el registro, OAuth y operaciones admin ' +
            'responderán 503 hasta configurarla en Render.'
        );
    }
}

function isDuplicateError(err) {
    return Boolean(err && (err.code === '23505' || err.code === 'ER_DUP_ENTRY'));
}

function isNoRowsError(err) {
    if (!err) return false;
    const msg = String(err.message || '');
    return err.code === 'PGRST116' || /no rows were returned/i.test(msg);
}

function isMissingBannerColumn(err) {
    if (!err) return false;
    return /banner_url/i.test(String(err.message || ''));
}

// Banners canónicos compartidos por la web, el móvil y el launcher de PC.
const BANNER_PRESET_IDS = new Set([
    'preset:cyber-grid',
    'preset:aurora-neon',
    'preset:shaders',
    'preset:amanecer',
    'preset:cerezo',
    'preset:nether',
    'preset:nieve'
]);
const BANNER_PRESET_ALIASES = {
    '../assets/images/captcha-bg/mc-bg-1.png': 'preset:shaders',
    '../assets/images/carousel/mc-amanecer.jpg': 'preset:amanecer',
    '../assets/images/carousel/mc-cerezo.jpg': 'preset:cerezo',
    '../assets/images/carousel/mc-nether.jpg': 'preset:nether',
    '../assets/images/carousel/mc-nieve.jpg': 'preset:nieve'
};

// Convierte rutas locales viejas y mayúsculas al id canónico del preset.
function normalizeBannerValue(value) {
    if (typeof value !== 'string') return value;
    const clean = value.trim();
    if (!clean) return '';
    const lower = clean.toLowerCase();
    if (lower.startsWith('preset:')) return BANNER_PRESET_IDS.has(lower) ? lower : lower;
    if (BANNER_PRESET_ALIASES[lower]) return BANNER_PRESET_ALIASES[lower];
    return clean;
}
const gameplayHeartbeats = new Map();

// --- Configuración de Pusher (Real-time notifications & chat) ---
let pusher = null;
try {
    pusher = new Pusher({
        appId: process.env.PUSHER_APP_ID || "1800000",
        key: process.env.PUSHER_KEY || "a2fb8d4323a44da53c63",
        secret: process.env.PUSHER_SECRET || "dummy_secret",
        cluster: process.env.PUSHER_CLUSTER || "us2",
        useTLS: true
    });
} catch (e) {
    console.warn('Pusher initialization warning:', e.message);
}

// Multer storage in memory for avatars and banners
const upload = multer({ 
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, fieldSize: 5 * 1024 * 1024 } // 5MB limit
});
const cosmeticStickerUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});
const launcherAchievementIds = new Set([
    'first_download',
    'first_launch',
    'melomano',
    'rey_del_pop',
    'socializer',
    'stylist',
    'configurator',
    'mod_hunter',
    'veteran',
    'explorer',
    'cleaner',
    'server_adder',
    'ram_master',
    'old_school',
    'bg_collector',
    'fullscreen_king',
    'modloader_expert',
    'safety_first'
]);
const cosmeticCssProperties = new Set([
    'background', 'background-color', 'background-image', 'backdrop-filter',
    'border', 'border-color', 'border-radius', 'border-style', 'border-width',
    'box-shadow', 'color', 'font-family', 'font-size', 'font-style',
    'font-weight', 'letter-spacing', 'line-height', 'text-shadow'
]);

function isCosmeticCssValid(cssCode) {
    if (typeof cssCode !== 'string' || cssCode.length > 12000 ||
        /url\s*\(|expression\s*\(|@import|javascript:|<\/style|behavior\s*:|-moz-binding|image-set\s*\(|image\s*\(|element\s*\(|paint\s*\(|cross-fade\s*\(|\/\*|\*\/|[\\<>{}\0]/i.test(cssCode)) {
        return false;
    }

    return cssCode.split(';').every(declaration => {
        const trimmed = declaration.trim();
        if (!trimmed) return true;
        const match = trimmed.match(/^([a-z-]+)\s*:\s*.+$/i);
        return Boolean(match && cosmeticCssProperties.has(match[1].toLowerCase()));
    });
}

function isCosmeticStickerConfigValid(stickerConfig, itemId) {
    if (!stickerConfig || typeof stickerConfig !== 'object' || Array.isArray(stickerConfig)) return false;
    const keys = Object.keys(stickerConfig);
    if (keys.length === 0) return true;
    if (keys.some(key => !['image_url', 'x', 'y', 'size', 'rotation', 'layer', 'scale_x', 'scale_y'].includes(key))) return false;

    const imageUrl = stickerConfig.image_url;
    if (typeof imageUrl !== 'string' || !itemId) return false;
    try {
        const url = new URL(imageUrl);
        const panelBase = new URL(panelUrl);
        const legacyBase = new URL(supabaseUrl);
        const isPanelMedia = url.origin === panelBase.origin && url.pathname.startsWith('/media/');
        const isLegacyMedia = url.origin === legacyBase.origin &&
            url.pathname === `/storage/v1/object/public/cosmetic-stickers/${itemId}.webp`;
        if (!isPanelMedia && !isLegacyMedia) {
            return false;
        }
    } catch {
        return false;
    }

    const layerValid = stickerConfig.layer === undefined || ['front', 'back'].includes(stickerConfig.layer);
    const scaleXValid = stickerConfig.scale_x === undefined || (Number.isFinite(stickerConfig.scale_x) && stickerConfig.scale_x >= 0.1 && stickerConfig.scale_x <= 10);
    const scaleYValid = stickerConfig.scale_y === undefined || (Number.isFinite(stickerConfig.scale_y) && stickerConfig.scale_y >= 0.1 && stickerConfig.scale_y <= 10);

    return Number.isFinite(stickerConfig.x) && stickerConfig.x >= -300 && stickerConfig.x <= 400 &&
        Number.isFinite(stickerConfig.y) && stickerConfig.y >= -300 && stickerConfig.y <= 400 &&
        Number.isFinite(stickerConfig.size) && stickerConfig.size >= 1 && stickerConfig.size <= 500 &&
        Number.isFinite(stickerConfig.rotation) && stickerConfig.rotation >= -180 && stickerConfig.rotation <= 180 &&
        layerValid && scaleXValid && scaleYValid;
}

// In-memory fallback caches
const mockData = {
    news: [
        { id: 1, title: 'Bienvenido a GLauncher', content: '¡El cliente web y launcher oficial ya están disponibles!', date: '2026-03-01' },
        { id: 2, title: 'Actualización v2.0', content: 'Mejoras en rendimiento, chat en tiempo real y personalización.', date: '2026-03-10' }
    ],
    chatHistory: {}
};

/**
 * Middleware para verificar autenticación JWT.
 */
const loginRequired = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Acceso denegado. Token no proporcionado.' });
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(401).json({ error: 'Token inválido o expirado.' });
        }
        req.user = user;
        next();
    });
};

/**
 * Middleware para verificar rol de Administrador.
 */
const adminRequired = async (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({ error: 'Acceso denegado. Usuario no autenticado.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('is_admin, role')
            .eq('id', req.user.id)
            .single();

        if (error || !user) {
            return res.status(404).json({ error: 'Usuario no encontrado.' });
        }

        if (user.is_admin || user.role === 'admin' || user.role === 'SuperAdmin') {
            return next();
        }

        return res.status(403).json({ error: 'Acceso denegado. Se requieren permisos de administrador.' });
    } catch (err) {
        return res.status(500).json({ error: 'Error al verificar permisos de administrador.' });
    }
};

const publicEndpoint = (req, res, next) => {
    next();
};

// --- Plantillas HTML para OAuth y Cargas ---
const getNeonLoaderHtml = (provider, targetUrl) => `
<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Conectando con ${provider}...</title>
    <style>
        body { margin: 0; padding: 0; display: flex; justify-content: center; align-items: center; height: 100vh; background: #050505; font-family: 'Segoe UI', sans-serif; overflow: hidden; }
        .loader-container { position: relative; display: flex; flex-direction: column; align-items: center; }
        .loader { position: relative; width: 150px; height: 150px; border-radius: 50%; background: linear-gradient(45deg, transparent, transparent 40%, #00ff0a); animation: animate 2s linear infinite; }
        .loader::before { content: ''; position: absolute; top: 6px; left: 6px; right: 6px; bottom: 6px; background: #050505; border-radius: 50%; z-index: 1000; }
        .loader::after { content: ''; position: absolute; top: 0px; left: 0px; right: 0px; bottom: 0px; background: linear-gradient(45deg, transparent, transparent 40%, #00ff0a); border-radius: 50%; z-index: 1; filter: blur(30px); }
        @keyframes animate { 0% { transform: rotate(0deg); filter: hue-rotate(0deg); } 100% { transform: rotate(360deg); filter: hue-rotate(360deg); } }
        h2 { color: #fff; margin-top: 20px; letter-spacing: 2px; text-transform: uppercase; font-size: 1.2rem; z-index: 1001; text-shadow: 0 0 10px #00ff0a; }
    </style>
</head>
<body>
    <div class="loader-container">
        <div class="loader"></div>
        <h2>Redirigiendo a ${provider}</h2>
    </div>
    <script>
        setTimeout(() => { window.location.href = '${targetUrl}'; }, 2000);
    </script>
</body>
</html>
`;

/**
 * Página que devuelve el navegador a la app de PC con el token por deep link.
 * Sirve para los logins sociales del launcher (return_to=glauncher://auth).
 */
const getAppRedirectHtml = (appUrl) => `
<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Volviendo a GLauncher</title>
    <style>
        body { margin: 0; display: flex; justify-content: center; align-items: center; height: 100vh; background: #050505; font-family: 'Segoe UI', sans-serif; color: #fff; text-align: center; }
        .box { padding: 24px; }
        h2 { letter-spacing: 1px; font-size: 1.1rem; }
        p { color: #9a9a9a; font-size: 0.85rem; }
        a { color: #00ff0a; font-size: 0.85rem; }
    </style>
</head>
<body>
    <div class="box">
        <h2>¡Listo!</h2>
        <p>Volviendo a GLauncher… Si no se abre solo, pulsa el enlace.</p>
        <a href="${appUrl}">Abrir GLauncher</a>
    </div>
    <script>
        window.location.href = '${appUrl}';
        setTimeout(() => { window.close(); }, 2500);
    </script>
</body>
</html>
`;

const getSuccessHtml = (token, targetUrl) => `
<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Autenticación Exitosa</title>
    <style>
        body { margin: 0; padding: 0; display: flex; justify-content: center; align-items: center; height: 100vh; background: #050505; font-family: 'Segoe UI', sans-serif; overflow: hidden; }
        .loader-container { position: relative; display: flex; flex-direction: column; align-items: center; }
        .loader { position: relative; width: 150px; height: 150px; border-radius: 50%; background: linear-gradient(45deg, transparent, transparent 40%, #00ff0a); animation: animate 2s linear infinite; }
        .loader::before { content: ''; position: absolute; top: 6px; left: 6px; right: 6px; bottom: 6px; background: #050505; border-radius: 50%; z-index: 1000; }
        .loader::after { content: ''; position: absolute; top: 0px; left: 0px; right: 0px; bottom: 0px; background: linear-gradient(45deg, transparent, transparent 40%, #00ff0a); border-radius: 50%; z-index: 1; filter: blur(30px); }
        @keyframes animate { 0% { transform: rotate(0deg); filter: hue-rotate(0deg); } 100% { transform: rotate(360deg); filter: hue-rotate(360deg); } }
        h2 { color: #fff; margin-top: 20px; letter-spacing: 2px; text-transform: uppercase; font-size: 1.2rem; z-index: 1001; text-shadow: 0 0 10px #00ff0a; }
        p { color: #aaa; margin-top: 10px; font-size: 0.9rem; z-index: 1001; }
    </style>
</head>
<body>
    <div class="loader-container">
        <div class="loader"></div>
        <h2>¡Autenticación Exitosa!</h2>
        <p>Redirigiendo a GLauncher...</p>
    </div>
    <script>
        localStorage.setItem('glauncher_token', '${token}');
        setTimeout(() => { window.location.href = '${targetUrl}?token=${token}'; }, 1500);
    </script>
</body>
</html>
`;

// =========================================================================
// OAUTH REAL (Google / Microsoft)
// -------------------------------------------------------------------------
// Con GOOGLE_CLIENT_ID/SECRET y MICROSOFT_CLIENT_ID/SECRET en el entorno se
// usa el flujo OAuth de verdad. Si faltan, se mantiene el flujo demo para
// desarrollo, pero ya no es lo que pasa por defecto en producción.
// =========================================================================
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const MICROSOFT_CLIENT_ID = process.env.MICROSOFT_CLIENT_ID || '';
const MICROSOFT_CLIENT_SECRET = process.env.MICROSOFT_CLIENT_SECRET || '';
const MICROSOFT_TENANT = process.env.MICROSOFT_TENANT || 'common';

const oauthConfigurado = {
    google: !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
    microsoft: !!(MICROSOFT_CLIENT_ID && MICROSOFT_CLIENT_SECRET)
};

if (!oauthConfigurado.google) console.warn('[Auth] GOOGLE_CLIENT_ID/SECRET sin configurar: Google usará el flujo demo.');
if (!oauthConfigurado.microsoft) console.warn('[Auth] MICROSOFT_CLIENT_ID/SECRET sin configurar: Microsoft usará el flujo demo.');

function baseUrlDe(req) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol;
    return `${proto}://${req.get('host')}`;
}

function codificarEstado(returnTo) {
    return Buffer.from(JSON.stringify({ r: returnTo || '' }), 'utf8').toString('base64url');
}

function returnToDe(req) {
    if (req.query.state) {
        try {
            const datos = JSON.parse(Buffer.from(String(req.query.state), 'base64url').toString('utf8'));
            if (datos && typeof datos.r === 'string') return datos.r;
        } catch (_) { /* estado manipulado: se ignora */ }
    }
    return req.query.return_to || '';
}

function urlAutorizacion(req, provider, returnTo) {
    const redirectUri = `${baseUrlDe(req)}/auth/${provider}/callback`;
    const state = codificarEstado(returnTo);

    if (provider === 'google') {
        const params = new URLSearchParams({
            client_id: GOOGLE_CLIENT_ID,
            redirect_uri: redirectUri,
            response_type: 'code',
            scope: 'openid email profile',
            access_type: 'offline',
            prompt: 'select_account',
            state
        });
        return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    }

    const params = new URLSearchParams({
        client_id: MICROSOFT_CLIENT_ID,
        response_type: 'code',
        redirect_uri: redirectUri,
        response_mode: 'query',
        scope: 'openid profile email User.Read',
        state
    });
    return `https://login.microsoftonline.com/${MICROSOFT_TENANT}/oauth2/v2.0/authorize?${params.toString()}`;
}

async function perfilDeGoogle(req) {
    const redirectUri = `${baseUrlDe(req)}/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code: String(req.query.code || ''),
            client_id: GOOGLE_CLIENT_ID,
            client_secret: GOOGLE_CLIENT_SECRET,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code'
        })
    });
    const tokens = await tokenRes.json();
    if (!tokens.access_token) throw new Error(tokens.error_description || 'Google no devolvió un token.');

    const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` }
    }).then(r => r.json());

    return { email: info.email, nombre: info.name, foto: info.picture };
}

async function perfilDeMicrosoft(req) {
    const redirectUri = `${baseUrlDe(req)}/auth/microsoft/callback`;
    const tokenRes = await fetch(`https://login.microsoftonline.com/${MICROSOFT_TENANT}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code: String(req.query.code || ''),
            client_id: MICROSOFT_CLIENT_ID,
            client_secret: MICROSOFT_CLIENT_SECRET,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            scope: 'openid profile email User.Read'
        })
    });
    const tokens = await tokenRes.json();
    if (!tokens.access_token) throw new Error(tokens.error_description || 'Microsoft no devolvió un token.');

    const me = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${tokens.access_token}` }
    }).then(r => r.json());

    return {
        email: me.mail || me.userPrincipalName,
        nombre: me.displayName,
        foto: null
    };
}

/** Hash corto y estable para derivar el usuario del correo. */
function sufijoEstable(texto) {
    let h = 2166136261;
    for (let i = 0; i < texto.length; i++) {
        h ^= texto.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36).padStart(6, '0').slice(0, 6);
}

/**
 * Busca o crea la cuenta de Supabase para el perfil OAuth.
 *
 * El usuario se deriva del correo con un sufijo estable, así cada persona
 * vuelve siempre a su misma cuenta y dos correos parecidos no se mezclan.
 */
async function asegurarUsuarioOAuth(provider, perfil) {
    if (!supabaseAdmin) throw new Error('Falta SUPABASE_SERVICE_ROLE_KEY en el backend.');

    const email = String(perfil.email || '').toLowerCase();
    const base = ((email.split('@')[0] || perfil.nombre || 'player')
        .replace(/[^a-zA-Z0-9_]/g, '')
        .slice(0, 9)) || 'player';
    const username = `${base}_${sufijoEstable(email || base)}`.slice(0, 16);

    const { data: existente } = await supabaseAdmin
        .from('users')
        .select('*')
        .eq('username', username)
        .maybeSingle();

    let user = existente;

    if (!user) {
        const { data: creado, error } = await supabaseAdmin
            .from('users')
            .insert({
                username,
                nickname: perfil.nombre || username,
                account_type: provider,
                register_complete: 'yes',
                role: 'Jugador',
                gcoins: 100,
                status: 'Disponible',
                profile_picture_url: perfil.foto || null
            })
            .select()
            .single();

        if (error) {
            // Carrera con otro login del mismo usuario: se vuelve a leer.
            const { data: reintento } = await supabaseAdmin
                .from('users')
                .select('*')
                .eq('username', username)
                .maybeSingle();
            user = reintento;
            if (!user) throw error;
        } else {
            user = creado;
        }
    }

    if (!user) throw new Error(`No se pudo crear la cuenta de ${provider}.`);

    if (perfil.foto && user.profile_picture_url !== perfil.foto) {
        await supabaseAdmin
            .from('users')
            .update({ profile_picture_url: perfil.foto })
            .eq('id', user.id);
        user.profile_picture_url = perfil.foto;
    }

    return user;
}

// ==========================================
// --- RUTAS PÚBLICAS Y DE AUTENTICACIÓN ---
// ==========================================

app.get('/', (req, res) => res.json({ message: 'GLauncher API Online', version: '2.0.0', db: DB_MODE }));
app.get('/api/news', (req, res) => res.json(mockData.news));

// Verificación de disponibilidad de username
app.post('/api/auth/check-username', async (req, res) => {
    const { username } = req.body;

    if (!username) {
        return res.status(400).json({ available: false, message: 'Nombre de usuario no proporcionado.' });
    }

    if (username.length > 16 || /\s/.test(username)) {
        return res.status(400).json({ available: false, message: 'Formato de usuario no válido.' });
    }

    try {
        const { data, error } = await supabase
            .from('users')
            .select('id')
            .eq('username', username)
            .maybeSingle();

        if (error && error.code !== 'PGRST116') {
            console.error('Error al verificar username en Supabase:', error);
            return res.json({ available: true });
        }

        return res.json({ available: !data });
    } catch (error) {
        console.error('Error al verificar el nombre de usuario:', error);
        res.status(500).json({ available: false, message: 'Error interno del servidor.' });
    }
});

// Registro de usuarios
app.post('/api/auth/register', async (req, res) => {
    const { username, password, security_code } = req.body;

    if (!username || !password || !security_code) {
        return res.status(400).json({ message: 'Todos los campos son requeridos.' });
    }
    if (password.length < 6) {
        return res.status(400).json({ message: 'La contraseña debe tener al menos 6 caracteres.' });
    }
    if (username.length > 16 || /\s/.test(username)) {
        return res.status(400).json({ message: 'El nombre de usuario debe tener máximo 16 caracteres y sin espacios.' });
    }
    if (String(security_code).length !== 6) {
        return res.status(400).json({ message: 'El código de seguridad debe tener 6 dígitos.' });
    }
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'El registro seguro no está configurado.' });
    }

    try {
        const password_hash = await bcrypt.hash(password, SALT_ROUNDS);

        const newUserData = {
            username,
            password_hash,
            security_code: String(security_code),
            account_type: 'standard',
            nickname: username,
            role: 'Jugador',
            gcoins: 100,
            play_time_seconds: 0,
            register_complete: 'yes'
        };

        const { data, error } = await supabaseAdmin
            .from('users')
            .insert([newUserData])
            .select()
            .single();

        if (error) {
            console.error('Error Supabase al insertar usuario:', error);
            if (isDuplicateError(error)) {
                return res.status(409).json({ message: 'El nombre de usuario ya está en uso.' });
            }
            return res.status(400).json({ message: error.message || 'Error al guardar el usuario en la base de datos.' });
        }

        const token = jwt.sign({ id: data.id, username: data.username, role: data.role }, JWT_SECRET, { expiresIn: '7d' });
        res.status(201).json({ message: 'Usuario registrado con éxito.', userId: data.id, token });

    } catch (error) {
        console.error('Error en el registro:', error);
        res.status(500).json({ message: error.message || 'Error interno al procesar el registro.' });
    }
});

// Verificación de credenciales (Paso 1 del Login)
app.post('/api/auth/check_credentials', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ message: 'Usuario y contraseña son requeridos.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('id, username, password_hash')
            .eq('username', username)
            .maybeSingle();

        if (error && !isNoRowsError(error)) {
            console.error('Error de BD en check_credentials:', error);
            return res.status(503).json({ message: 'Servicio de base de datos no disponible temporalmente.' });
        }
        if (!user) {
            return res.status(401).json({ message: 'El usuario no existe o las credenciales son incorrectas.' });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: 'Contraseña incorrecta.' });
        }

        res.json({ message: 'Credenciales válidas.', success: true });
    } catch (err) {
        console.error('Error en check_credentials:', err);
        res.status(500).json({ message: 'Error interno en el servidor.' });
    }
});

// ========================================================
// --- RECUPERACIÓN DE CONTRASEÑA (EMAIL / USERNAME / PIN) ---
// ========================================================

// 1. Validar PIN o enviar código a Gmail
app.post('/api/auth/forgot_password', async (req, res) => {
    const { username, security_code, security_pin, email } = req.body;
    const pin = security_code || security_pin;

    if (!username) {
        return res.status(400).json({ message: 'El nombre de usuario es requerido.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('id, username, security_code, email')
            .eq('username', username)
            .maybeSingle();

        if (error || !user) {
            return res.status(404).json({ message: 'No se encontró ninguna cuenta con ese usuario.' });
        }

        // Si se envió PIN, verificar que coincida
        if (pin && String(user.security_code) !== String(pin)) {
            return res.status(401).json({ message: 'El PIN de seguridad no es correcto.' });
        }

        // Si se especifica un email para enviar el código
        const targetEmail = email || user.email;
        let generatedCode = Math.floor(100000 + Math.random() * 900000).toString();

        if (targetEmail) {
            recoveryOtpStore.set(username.toLowerCase(), {
                code: generatedCode,
                email: targetEmail,
                expiresAt: Date.now() + 10 * 60 * 1000 // 10 minutos
            });

            await sendGLauncherVerificationEmail(
                targetEmail,
                generatedCode,
                'Código de Recuperación de Cuenta',
                'Recuperación de Contraseña',
                `Hola <strong>${user.username}</strong>, usa el siguiente código de 6 dígitos para restablecer la contraseña de tu cuenta:`
            );
        }

        res.json({ 
            success: true, 
            message: targetEmail 
                ? `Código enviado con éxito a ${targetEmail}. Revisa tu bandeja de entrada o spam.`
                : 'Identidad y PIN validados exitosamente.',
            hasEmail: !!targetEmail
        });

    } catch (err) {
        console.error('Error en forgot_password:', err);
        res.status(500).json({ message: 'Error interno al procesar la recuperación.' });
    }
});

// 2. Aplicar nueva contraseña con PIN o Código OTP
app.post('/api/auth/reset_password', async (req, res) => {
    const { username, security_code, security_pin, token, new_password } = req.body;
    const pin = security_code || security_pin;

    if (!username || !new_password || new_password.length < 6) {
        return res.status(400).json({ message: 'Usuario y nueva contraseña válida (mín. 6 caracteres) son requeridos.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('id, username, security_code, email')
            .eq('username', username)
            .maybeSingle();

        if (error || !user) {
            return res.status(404).json({ message: 'El usuario no existe.' });
        }

        // Validación de autorización: o coincide el código OTP enviado a Gmail, o coincide el PIN de 6 dígitos
        let authorized = false;

        if (token) {
            const cached = recoveryOtpStore.get(username.toLowerCase());
            if (cached && cached.code === String(token).trim() && cached.expiresAt > Date.now()) {
                authorized = true;
                recoveryOtpStore.delete(username.toLowerCase());
            }
        }

        if (!authorized && pin && String(user.security_code) === String(pin)) {
            authorized = true;
        }

        if (!authorized) {
            return res.status(401).json({ message: 'El código OTP de Gmail o el PIN de seguridad son inválidos o han expirado.' });
        }

        // Actualizar contraseña
        const password_hash = await bcrypt.hash(new_password, SALT_ROUNDS);
        const { error: updateErr } = await (supabaseAdmin || supabase)
            .from('users')
            .update({ password_hash })
            .eq('id', user.id);

        if (updateErr) throw updateErr;

        res.json({ success: true, message: '¡Contraseña restablecida con éxito!' });

    } catch (err) {
        console.error('Error en reset_password:', err);
        res.status(500).json({ message: 'Error al actualizar la contraseña.' });
    }
});

// 3. Verificación de PIN directo
app.post('/api/auth/verify_pin', async (req, res) => {
    const { username, security_code, security_pin } = req.body;
    const pin = security_code || security_pin;

    if (!username || !pin) {
        return res.status(400).json({ message: 'Usuario y PIN de seguridad requeridos.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('id, username, security_code')
            .eq('username', username)
            .maybeSingle();

        if (error || !user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        if (String(user.security_code) !== String(pin)) {
            return res.status(401).json({ message: 'El PIN de seguridad es incorrecto.' });
        }

        res.json({ success: true, message: 'PIN verificado con éxito.' });
    } catch (err) {
        console.error('Error en verify_pin:', err);
        res.status(500).json({ message: 'Error al verificar PIN.' });
    }
});

// Inicio de sesión (Paso 2 con código de seguridad)
app.post('/api/auth/login', async (req, res) => {
    const { username, password, security_code } = req.body;

    if (!username || !password) {
        return res.status(400).json({ message: 'Usuario y contraseña requeridos.' });
    }

    try {
        const { data: user, error: userError } = await supabase
            .from('users')
            .select('*')
            .eq('username', username)
            .single();

        if (userError && !isNoRowsError(userError)) {
            console.error('Error de BD en login:', userError);
            return res.status(503).json({ message: 'Servicio de base de datos no disponible temporalmente.' });
        }
        if (!user) {
            return res.status(401).json({ message: 'Credenciales incorrectas.' });
        }

        const isPasswordCorrect = await bcrypt.compare(password, user.password_hash);
        if (!isPasswordCorrect) {
            return res.status(401).json({ message: 'Credenciales incorrectas.' });
        }

        if (security_code && String(user.security_code) !== String(security_code)) {
            return res.status(401).json({ message: 'El código de seguridad es incorrecto.' });
        }

        const token = jwt.sign(
            { id: user.id, username: user.username, role: user.role, is_admin: user.is_admin }, 
            JWT_SECRET, 
            { expiresIn: '7d' }
        );

        res.json({ 
            token, 
            user: {
                id: user.id,
                username: user.username,
                nickname: user.nickname,
                role: user.role,
                avatar_url: user.avatar_url || user.profile_picture_url
            }
        });
    } catch (err) {
        console.error('Error en login:', err);
        res.status(500).json({ message: 'Error interno en el servidor.' });
    }
});

// OAuth Google / Microsoft simulados/reales
app.get('/login/google', (req, res) => {
    const returnTo = req.query.return_to || req.headers.referer || process.env.FRONTEND_DASHBOARD_URL || '';
    // Con credenciales se va al OAuth real de Google; sin ellas, flujo demo.
    if (oauthConfigurado.google) return res.redirect(urlAutorizacion(req, 'google', returnTo));
    const redirectUri = `${baseUrlDe(req)}/auth/google/callback?return_to=${encodeURIComponent(returnTo)}`;
    res.send(getNeonLoaderHtml('Google', redirectUri));
});

app.get('/auth/google/callback', async (req, res) => {
    try {
        if (!supabaseAdmin) {
            return res.status(503).send(
                '<h1>Inicio de sesión no configurado</h1>' +
                '<p>Al backend le falta la variable <b>SUPABASE_SERVICE_ROLE_KEY</b>.</p>' +
                '<p>Añádela en Supabase → Project Settings → API → service_role y reinicia el servidor.</p>'
            );
        }
        if (req.query.error) {
            const motivo = String(req.query.error_description || req.query.error).replace(/</g, '&lt;');
            return res.status(400).send(`<h1>Inicio de sesión cancelado</h1><p>${motivo}</p>`);
        }
        const returnTo = returnToDe(req);
        // La app de PC pide volver con glaucher://auth. En ese caso hay que
        // devolver el token por deep link: antes se construía "null/src/html/
        // dashboard.html" porque una URL de app no tiene origin HTTP.
        const esApp = /^glauncher:/i.test(returnTo);
        let targetHost = '';
        if (returnTo && !esApp) {
            try { targetHost = new URL(returnTo).origin; } catch (_) { targetHost = ''; }
        }
        const targetDashboard = targetHost ? `${targetHost}/src/html/dashboard.html` : '/src/html/dashboard.html';

        let user;
        if (oauthConfigurado.google && req.query.code) {
            // Login real: se pide el perfil a Google y se busca/crea su cuenta.
            user = await asegurarUsuarioOAuth('google', await perfilDeGoogle(req));
        } else {
            // Flujo demo (solo sin credenciales o sin código): cuenta estable por
            // navegador, para no perder la sesión en cada intento.
            const cookies = Object.fromEntries((req.headers.cookie || '').split(';')
                .map(parte => parte.trim().split('='))
                .filter(par => par.length === 2));
            const cuentaPrevia = cookies['glauncher_social_google'];
            const demoEmail = cuentaPrevia || `gamer_${Math.floor(1000 + Math.random() * 9000)}`;
            if (!cuentaPrevia) {
                res.setHeader('Set-Cookie', `glauncher_social_google=${demoEmail}; Path=/; Max-Age=31536000; SameSite=Lax`);
            }
            let { data: demoUser } = await supabaseAdmin.from('users').select('*').eq('username', demoEmail).maybeSingle();

            if (!demoUser) {
                const { data: newUser, error } = await supabaseAdmin.from('users').insert({
                    username: demoEmail,
                    nickname: demoEmail,
                    account_type: 'google',
                    register_complete: 'yes',
                    role: 'Jugador',
                    gcoins: 100,
                    status: 'Disponible'
                }).select().single();
                if (error || !newUser) throw error || new Error('No se pudo crear la cuenta.');
                demoUser = newUser;
            }
            user = demoUser;
        }

        const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
        if (esApp) {
            const destino = new URL(returnTo);
            destino.searchParams.set('token', token);
            destino.searchParams.set('user', user.username);
            return res.send(getAppRedirectHtml(destino.toString()));
        }
        res.send(getSuccessHtml(token, targetDashboard));
    } catch (error) {
        console.error('Error OAuth Google:', error);
        res.status(500).send('<h1>Error de autenticación Google</h1>');
    }
});

app.get('/login/microsoft', (req, res) => {
    const returnTo = req.query.return_to || req.headers.referer || process.env.FRONTEND_DASHBOARD_URL || '';
    if (oauthConfigurado.microsoft) return res.redirect(urlAutorizacion(req, 'microsoft', returnTo));
    const redirectUri = `${baseUrlDe(req)}/auth/microsoft/callback?return_to=${encodeURIComponent(returnTo)}`;
    res.send(getNeonLoaderHtml('Microsoft', redirectUri));
});

app.get('/auth/microsoft/callback', async (req, res) => {
    try {
        if (!supabaseAdmin) {
            return res.status(503).send(
                '<h1>Inicio de sesión no configurado</h1>' +
                '<p>Al backend le falta la variable <b>SUPABASE_SERVICE_ROLE_KEY</b>.</p>' +
                '<p>Añádela en Supabase → Project Settings → API → service_role y reinicia el servidor.</p>'
            );
        }
        if (req.query.error) {
            const motivo = String(req.query.error_description || req.query.error).replace(/</g, '&lt;');
            return res.status(400).send(`<h1>Inicio de sesión cancelado</h1><p>${motivo}</p>`);
        }
        const returnTo = returnToDe(req);
        // La app de PC pide volver con glaucher://auth. En ese caso hay que
        // devolver el token por deep link: antes se construía "null/src/html/
        // dashboard.html" porque una URL de app no tiene origin HTTP.
        const esApp = /^glauncher:/i.test(returnTo);
        let targetHost = '';
        if (returnTo && !esApp) {
            try { targetHost = new URL(returnTo).origin; } catch (_) { targetHost = ''; }
        }
        const targetDashboard = targetHost ? `${targetHost}/src/html/dashboard.html` : '/src/html/dashboard.html';

        let user;
        if (oauthConfigurado.microsoft && req.query.code) {
            user = await asegurarUsuarioOAuth('microsoft', await perfilDeMicrosoft(req));
        } else {
            const cookies = Object.fromEntries((req.headers.cookie || '').split(';')
                .map(parte => parte.trim().split('='))
                .filter(par => par.length === 2));
            const cuentaPrevia = cookies['glauncher_social_microsoft'];
            const demoEmail = cuentaPrevia || `msft_${Math.floor(1000 + Math.random() * 9000)}`;
            if (!cuentaPrevia) {
                res.setHeader('Set-Cookie', `glauncher_social_microsoft=${demoEmail}; Path=/; Max-Age=31536000; SameSite=Lax`);
            }
            let { data: demoUser } = await supabaseAdmin.from('users').select('*').eq('username', demoEmail).maybeSingle();

            if (!demoUser) {
                const { data: newUser, error } = await supabaseAdmin.from('users').insert({
                    username: demoEmail,
                    nickname: demoEmail,
                    account_type: 'microsoft',
                    register_complete: 'yes',
                    role: 'Jugador',
                    gcoins: 100,
                    status: 'Disponible'
                }).select().single();
                if (error || !newUser) throw error || new Error('No se pudo crear la cuenta.');
                demoUser = newUser;
            }
            user = demoUser;
        }

        const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
        if (esApp) {
            const destino = new URL(returnTo);
            destino.searchParams.set('token', token);
            destino.searchParams.set('user', user.username);
            return res.send(getAppRedirectHtml(destino.toString()));
        }
        res.send(getSuccessHtml(token, targetDashboard));
    } catch (error) {
        console.error('Error OAuth Microsoft:', error);
        res.status(500).send('<h1>Error de autenticación Microsoft</h1>');
    }
});

// ==========================================
// --- RUTAS DE USUARIO Y DASHBOARD ---
// ==========================================

// Obtener datos del perfil de usuario
app.get('/api/user_info', loginRequired, async (req, res) => {
    try {
        let { data: user, error } = await supabase
            .from('users')
            .select('id, username, nickname, gcoins, play_time_seconds, created_at, account_type, profile_picture_url, banner_url, role, is_admin, register_complete, status, show_online, allow_requests')
            .eq('id', req.user.id)
            .single();

        // Fallback si la columna banner_url aún no existe en la base de datos
        if (error && /banner_url/i.test(String(error.message || ''))) {
            ({ data: user, error } = await supabase
                .from('users')
                .select('id, username, nickname, gcoins, play_time_seconds, created_at, account_type, profile_picture_url, role, is_admin, register_complete, status, show_online, allow_requests')
                .eq('id', req.user.id)
                .single());
        }

        if (error || !user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        if (!supabaseAdmin) {
            return res.status(503).json({ message: 'El inventario de cosméticos no está configurado.' });
        }
        const { data: cosmetics, error: cosmeticsError } = await supabaseAdmin
            .from('user_cosmetics')
            .select('item_id, item_type, equipped')
            .eq('user_id', req.user.id);
        if (cosmeticsError) throw cosmeticsError;

        // Formato unificado de avatar y banner
        user.avatar_url = user.profile_picture_url || `https://crafatar.com/avatars/${user.username}?size=100&overlay`;
        user.banner_url = user.banner_url ? normalizeBannerValue(user.banner_url) : null;
        user.status = user.status || 'Disponible';
        user.owned_cosmetics = (cosmetics || []).map(cosmetic => cosmetic.item_id);
        user.equipped_cosmetics = Object.fromEntries(
            (cosmetics || [])
                .filter(cosmetic => cosmetic.equipped)
                .map(cosmetic => [cosmetic.item_type, cosmetic.item_id])
        );

        res.json(user);
    } catch (err) {
        console.error('Error al obtener user_info:', err);
        res.status(500).json({ message: 'Error al obtener datos de usuario.' });
    }
});

app.get('/api/achievements/me', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La sincronización de logros no está configurada.' });
    }
    try {
        const { data, error } = await supabaseAdmin
            .from('user_achievements')
            .select('achievement_id, unlocked_at')
            .eq('user_id', req.user.id)
            .order('unlocked_at', { ascending: true });
        if (error) throw error;
        return res.json(data || []);
    } catch (err) {
        console.error('Error al cargar logros del usuario:', err);
        return res.status(500).json({ message: 'No se pudieron cargar los logros. Verifica la migración user_achievements.' });
    }
});

app.post('/api/achievements/sync', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La sincronización de logros no está configurada.' });
    }
    const achievementIds = req.body?.achievement_ids;
    if (!Array.isArray(achievementIds) || achievementIds.length > launcherAchievementIds.size ||
        achievementIds.some(id => typeof id !== 'string' || !launcherAchievementIds.has(id))) {
        return res.status(400).json({ message: 'La lista de logros no es válida.' });
    }
    if (!achievementIds.length) return res.json({ success: true, synced: 0 });

    try {
        const rows = [...new Set(achievementIds)].map(achievement_id => ({
            user_id: req.user.id,
            achievement_id
        }));
        const { error } = await supabaseAdmin
            .from('user_achievements')
            .upsert(rows, { onConflict: 'user_id,achievement_id', ignoreDuplicates: true });
        if (error) throw error;
        return res.json({ success: true, synced: rows.length });
    } catch (err) {
        console.error('Error al sincronizar logros del usuario:', err);
        return res.status(500).json({ message: 'No se pudieron sincronizar los logros. Verifica la migración user_achievements.' });
    }
});

app.get('/api/progression/me', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La sincronización de niveles no está configurada.' });
    }

    try {
        const { error: ensureError } = await supabaseAdmin
            .from('user_progression')
            .upsert({ user_id: req.user.id, xp: 0 }, { onConflict: 'user_id', ignoreDuplicates: true });
        if (ensureError) throw ensureError;

        const [
            { data: progression, error: progressionError },
            { data: claims, error: claimsError },
            { data: cosmetics, error: cosmeticsError }
        ] = await Promise.all([
            supabaseAdmin.from('user_progression').select('xp').eq('user_id', req.user.id).single(),
            supabaseAdmin.from('user_level_reward_claims').select('level').eq('user_id', req.user.id),
            supabaseAdmin.from('user_cosmetics').select('item_id').eq('user_id', req.user.id)
        ]);
        if (progressionError) throw progressionError;
        if (claimsError) throw claimsError;
        if (cosmeticsError) throw cosmeticsError;

        const xp = Number(progression.xp) || 0;
        const level = Math.floor(xp / 100) + 1;
        const claimedRewards = (claims || []).map(claim => claim.level).sort((a, b) => a - b);
        const claimedSet = new Set(claimedRewards);
        const pendingRewards = [];
        for (let rewardLevel = 5; rewardLevel <= level; rewardLevel += 5) {
            if (!claimedSet.has(rewardLevel)) pendingRewards.push(rewardLevel);
        }
        const rank = level >= 50 ? 'LEYENDA'
            : level >= 30 ? 'ÉLITE'
                : level >= 20 ? 'VETERANO'
                    : level >= 10 ? 'AVENTURERO'
                        : level >= 5 ? 'EXPLORADOR' : 'JUGADOR GLOBAL';

        return res.json({
            xp,
            level,
            rank,
            xp_in_level: xp % 100,
            xp_to_next_level: 100 - (xp % 100),
            pending_rewards: pendingRewards,
            claimed_rewards: claimedRewards,
            owned_cosmetics: (cosmetics || []).map(cosmetic => cosmetic.item_id)
        });
    } catch (err) {
        console.error('Error al cargar la progresión del usuario:', err);
        return res.status(500).json({ message: 'No se pudo cargar la progresión. Verifica la migración player_progression.' });
    }
});

app.post('/api/progression/rewards/claim', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las recompensas de nivel no están configuradas.' });
    }

    const level = Number(req.body?.level);
    const itemId = typeof req.body?.item_id === 'string' ? req.body.item_id : '';
    if (!Number.isSafeInteger(level) || level < 5 || level % 5 !== 0 || !itemId) {
        return res.status(400).json({ message: 'El nivel o el cosmético de la recompensa no son válidos.' });
    }

    try {
        const { data, error } = await supabaseAdmin.rpc('claim_level_cosmetic', {
            p_user_id: req.user.id,
            p_level: level,
            p_item_id: itemId
        });
        if (error) throw error;
        const result = Array.isArray(data) ? data[0] : data;
        return res.json({ success: true, ...result });
    } catch (err) {
        const message = String(err.message || '');
        if (message.includes('LEVEL_REWARD_NOT_EARNED')) {
            return res.status(400).json({ message: 'Aún no has alcanzado ese nivel.' });
        }
        if (message.includes('COSMETIC_ALREADY_OWNED')) {
            return res.status(409).json({ message: 'Ya tienes ese cosmético. Elige otro.' });
        }
        if (message.includes('INVALID_REWARD_LEVEL') || message.includes('INVALID_COSMETIC')) {
            return res.status(400).json({ message: 'El nivel o el cosmético de la recompensa no son válidos.' });
        }
        if (message.includes('user_level_reward_claims_pkey')) {
            return res.status(409).json({ message: 'Esta recompensa de nivel ya fue reclamada.' });
        }
        console.error('Error al reclamar recompensa de nivel:', err);
        return res.status(500).json({ message: 'No se pudo reclamar la recompensa de nivel.' });
    }
});

app.get('/api/shop/cosmetics', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'El catálogo de cosméticos no está configurado.' });
    }
    try {
        const { data, error } = await supabaseAdmin
            .from('cosmetic_catalog')
            .select('item_id, name, type, price, icon, description, css_code, sticker_config')
            .eq('enabled', true)
            .order('type', { ascending: true })
            .order('price', { ascending: true });
        if (error) throw error;
        return res.json(data || []);
    } catch (err) {
        console.error('Error al cargar el catálogo de cosméticos:', err);
        return res.status(500).json({ message: 'No se pudo cargar el catálogo de cosméticos.' });
    }
});

app.get('/api/cosmetics/me', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'El inventario de cosméticos no está configurado.' });
    }
    try {
        const { data: owned, error: ownedError } = await supabaseAdmin
            .from('user_cosmetics')
            .select('item_id, item_type, source, equipped, acquired_at')
            .eq('user_id', req.user.id)
            .order('acquired_at', { ascending: true });
        if (ownedError) throw ownedError;

        const ids = (owned || []).map(item => item.item_id);
        const { data: catalog, error: catalogError } = ids.length
            ? await supabaseAdmin
                .from('cosmetic_catalog')
                .select('item_id, name, type, price, icon, description, css_code, sticker_config, enabled')
                .in('item_id', ids)
            : { data: [], error: null };
        if (catalogError) throw catalogError;

        const catalogById = new Map((catalog || []).map(item => [item.item_id, item]));
        return res.json({
            items: (owned || []).map(item => ({
                ...catalogById.get(item.item_id),
                item_id: item.item_id,
                type: item.item_type,
                source: item.source,
                equipped: item.equipped,
                acquired_at: item.acquired_at
            })),
            equipped: Object.fromEntries(
                (owned || [])
                    .filter(item => item.equipped)
                    .map(item => [item.item_type, item.item_id])
            )
        });
    } catch (err) {
        console.error('Error al cargar el inventario de cosméticos:', err);
        return res.status(500).json({ message: 'No se pudo cargar el inventario de cosméticos.' });
    }
});

app.post('/api/cosmetics/equip', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'El equipamiento de cosméticos no está configurado.' });
    }
    const type = req.body?.type;
    const itemId = req.body?.item_id === null ? null : req.body?.item_id;
    if (!['bubble', 'nametag', 'badge'].includes(type) ||
        (itemId !== null && (typeof itemId !== 'string' || !itemId))) {
        return res.status(400).json({ message: 'El tipo o el artículo seleccionado no son válidos.' });
    }

    try {
        const { data, error } = await supabaseAdmin.rpc('set_user_equipped_cosmetic', {
            p_user_id: req.user.id,
            p_type: type,
            p_item_id: itemId
        });
        if (error) throw error;
        const result = Array.isArray(data) ? data[0] : data;
        return res.json({ success: true, ...result });
    } catch (err) {
        const message = String(err.message || '');
        if (message.includes('COSMETIC_NOT_OWNED')) {
            return res.status(403).json({ message: 'Solo puedes equipar cosméticos que ya tienes.' });
        }
        if (message.includes('INVALID_COSMETIC_TYPE')) {
            return res.status(400).json({ message: 'El tipo del cosmético no es válido.' });
        }
        console.error('Error al equipar cosmético:', err);
        return res.status(500).json({ message: 'No se pudo actualizar el cosmético equipado.' });
    }
});

app.get('/api/admin/cosmetics', loginRequired, adminRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La administración del catálogo no está configurada.' });
    }
    try {
        const { data, error } = await supabaseAdmin
            .from('cosmetic_catalog')
            .select('item_id, name, type, price, icon, description, css_code, sticker_config, enabled, updated_at')
            .order('updated_at', { ascending: false });
        if (error) throw error;
        return res.json(data || []);
    } catch (err) {
        console.error('Error al cargar el catálogo de administración:', err);
        return res.status(500).json({ message: 'No se pudo cargar el catálogo de administración.' });
    }
});

app.post('/api/admin/cosmetics', loginRequired, adminRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La administración del catálogo no está configurada.' });
    }
    const itemId = typeof req.body?.item_id === 'string' ? req.body.item_id : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const type = req.body?.type;
    const icon = typeof req.body?.icon === 'string' ? req.body.icon : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const cssCode = typeof req.body?.css_code === 'string' ? req.body.css_code : '';
    const stickerConfig = req.body?.sticker_config === undefined ? {} : req.body.sticker_config;
    const price = Number(req.body?.price);
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(itemId) ||
        !name || name.length > 100 ||
        !['bubble', 'nametag', 'badge'].includes(type) ||
        !Number.isSafeInteger(price) || price < 0 || price > 100000 ||
        !icon || icon.length > 32 ||
        description.length > 500 ||
        !isCosmeticCssValid(cssCode) ||
        !isCosmeticStickerConfigValid(stickerConfig, itemId)) {
        return res.status(400).json({ message: 'Los datos del cosmético no son válidos.' });
    }

    try {
        const { data, error } = await supabaseAdmin
            .from('cosmetic_catalog')
            .insert({
                item_id: itemId,
                name,
                type,
                price,
                icon,
                description,
                css_code: cssCode,
                sticker_config: stickerConfig,
                enabled: true
            })
            .select('item_id, name, type, price, icon, description, css_code, sticker_config, enabled')
            .single();
        if (error) {
            if (error.code === '23505') return res.status(409).json({ message: 'Ya existe un cosmético con ese identificador.' });
            throw error;
        }
        return res.status(201).json(data);
    } catch (err) {
        console.error('Error al crear cosmético del catálogo:', err);
        return res.status(500).json({ message: 'No se pudo crear el cosmético.' });
    }
});

app.post(
    '/api/admin/cosmetics/:itemId/sticker',
    loginRequired,
    adminRequired,
    (req, res, next) => cosmeticStickerUpload.single('sticker')(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ message: 'La imagen no puede superar los 5 MB.' });
        }
        return res.status(400).json({ message: 'No se pudo leer la imagen enviada.' });
    }),
    async (req, res) => {
        if (!supabaseAdmin) {
            return res.status(503).json({ message: 'El almacenamiento de stickers no está configurado.' });
        }
        const itemId = req.params.itemId;
        if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(itemId)) {
            return res.status(400).json({ message: 'El identificador de la burbuja no es válido.' });
        }
        if (!req.file) {
            return res.status(400).json({ message: 'Selecciona una imagen PNG, JPEG o WebP.' });
        }
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(req.file.mimetype)) {
            return res.status(415).json({ message: 'Solo se permiten imágenes PNG, JPEG o WebP.' });
        }

        try {
            const { data: bubble, error: lookupError } = await supabaseAdmin
                .from('cosmetic_catalog')
                .select('item_id, type, sticker_config')
                .eq('item_id', itemId)
                .maybeSingle();
            if (lookupError) throw lookupError;
            if (!bubble || bubble.type !== 'bubble') {
                return res.status(404).json({ message: 'No se encontró esa burbuja.' });
            }

            let webpBuffer;
            try {
                const image = sharp(req.file.buffer, { limitInputPixels: 16777216 });
                const metadata = await image.metadata();
                if (!['png', 'jpeg', 'webp'].includes(metadata.format)) {
                    return res.status(415).json({ message: 'El contenido del archivo no es una imagen PNG, JPEG o WebP válida.' });
                }
                webpBuffer = await image
                    .rotate()
                    .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
                    .webp({ quality: 86 })
                    .toBuffer();
            } catch {
                return res.status(415).json({ message: 'El archivo está dañado o no se puede procesar como imagen.' });
            }

            const objectPath = `${itemId}.webp`;
            const { error: uploadError } = await supabaseAdmin.storage
                .from('cosmetic-stickers')
                .upload(objectPath, webpBuffer, {
                    contentType: 'image/webp',
                    cacheControl: '0',
                    upsert: true
                });
            if (uploadError) throw uploadError;

            const { data: publicUrlData } = supabaseAdmin.storage
                .from('cosmetic-stickers')
                .getPublicUrl(objectPath);
            const stickerConfig = {
                image_url: `${publicUrlData.publicUrl}?v=${Date.now()}`,
                x: Number.isFinite(bubble.sticker_config?.x) ? bubble.sticker_config.x : 50,
                y: Number.isFinite(bubble.sticker_config?.y) ? bubble.sticker_config.y : 50,
                size: Number.isFinite(bubble.sticker_config?.size) ? bubble.sticker_config.size : 100,
                rotation: Number.isFinite(bubble.sticker_config?.rotation) ? bubble.sticker_config.rotation : 0,
                layer: bubble.sticker_config?.layer === 'front' ? 'front' : 'back',
                scale_x: Number.isFinite(bubble.sticker_config?.scale_x) ? bubble.sticker_config.scale_x : 1,
                scale_y: Number.isFinite(bubble.sticker_config?.scale_y) ? bubble.sticker_config.scale_y : 1
            };
            const { data, error: updateError } = await supabaseAdmin
                .from('cosmetic_catalog')
                .update({ sticker_config: stickerConfig, updated_at: new Date().toISOString() })
                .eq('item_id', itemId)
                .select('item_id, sticker_config')
                .single();
            if (updateError) throw updateError;
            return res.json(data);
        } catch (err) {
            console.error('Error al guardar sticker de burbuja:', err);
            return res.status(500).json({ message: 'No se pudo guardar la imagen del sticker.' });
        }
    }
);

app.put('/api/admin/cosmetics/:itemId', loginRequired, adminRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La administración del catálogo no está configurada.' });
    }
    const itemId = req.params.itemId;
    const updates = {};
    if (typeof req.body?.name === 'string') updates.name = req.body.name.trim();
    if (req.body?.type !== undefined) updates.type = req.body.type;
    if (req.body?.price !== undefined) updates.price = Number(req.body.price);
    if (typeof req.body?.icon === 'string') updates.icon = req.body.icon;
    if (typeof req.body?.description === 'string') updates.description = req.body.description.trim();
    if (typeof req.body?.css_code === 'string') updates.css_code = req.body.css_code;
    if (req.body?.sticker_config !== undefined) updates.sticker_config = req.body.sticker_config;
    if (typeof req.body?.enabled === 'boolean') updates.enabled = req.body.enabled;

    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(itemId) ||
        !Object.keys(updates).length ||
        (updates.name !== undefined && (!updates.name || updates.name.length > 100)) ||
        (updates.type !== undefined && !['bubble', 'nametag', 'badge'].includes(updates.type)) ||
        (updates.price !== undefined && (!Number.isSafeInteger(updates.price) || updates.price < 0 || updates.price > 100000)) ||
        (updates.icon !== undefined && (!updates.icon || updates.icon.length > 32)) ||
        (updates.description !== undefined && updates.description.length > 500) ||
        (updates.css_code !== undefined && !isCosmeticCssValid(updates.css_code)) ||
        (updates.sticker_config !== undefined && !isCosmeticStickerConfigValid(updates.sticker_config, itemId))) {
        return res.status(400).json({ message: 'Los datos del cosmético no son válidos.' });
    }

    try {
        const { data, error } = await supabaseAdmin
            .from('cosmetic_catalog')
            .update({ ...updates, updated_at: new Date().toISOString() })
            .eq('item_id', itemId)
            .select('item_id, name, type, price, icon, description, css_code, sticker_config, enabled')
            .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ message: 'Cosmético no encontrado.' });
        return res.json(data);
    } catch (err) {
        console.error('Error al actualizar cosmético del catálogo:', err);
        return res.status(500).json({ message: 'No se pudo actualizar el cosmético.' });
    }
});

app.delete('/api/admin/cosmetics/:itemId', loginRequired, adminRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La administración del catálogo no está configurada.' });
    }
    try {
        const { data, error } = await supabaseAdmin
            .from('cosmetic_catalog')
            .update({ enabled: false, updated_at: new Date().toISOString() })
            .eq('item_id', req.params.itemId)
            .select('item_id')
            .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ message: 'Cosmético no encontrado.' });
        return res.json({ success: true, item_id: data.item_id, enabled: false });
    } catch (err) {
        console.error('Error al desactivar cosmético del catálogo:', err);
        return res.status(500).json({ message: 'No se pudo desactivar el cosmético.' });
    }
});

// Buscar usuarios en la base de datos (Real-time search)
app.get('/api/users/search', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La búsqueda social no está configurada.' });
    }
    const query = req.query.q || req.query.query || '';
    if (!query || query.trim().length === 0) {
        return res.json([]);
    }

    try {
        let { data: users, error } = await supabaseAdmin
            .from('users')
            .select('id, username, nickname, profile_picture_url, banner_url, role, status')
            .ilike('username', `%${query.trim()}%`)
            .neq('id', req.user.id)
            .limit(20);

        if (isMissingBannerColumn(error)) {
            ({ data: users, error } = await supabaseAdmin
                .from('users')
                .select('id, username, nickname, profile_picture_url, role, status')
                .ilike('username', `%${query.trim()}%`)
                .neq('id', req.user.id)
                .limit(20));
        }

        if (error) {
            console.error('Error en búsqueda de usuarios:', error);
            return res.status(500).json({ message: 'No se pudo buscar usuarios.' });
        }

        const formattedUsers = (users || []).map(u => ({
            id: u.id,
            username: u.username,
            nickname: u.nickname || u.username,
            avatar_url: u.profile_picture_url || `https://crafatar.com/avatars/${u.username}?size=100&overlay`,
            banner_url: u.banner_url || null,
            role: u.role || 'Jugador',
            status: u.status || 'Disponible'
        }));

        res.json(formattedUsers);
    } catch (err) {
        console.error('Error en /api/users/search:', err);
        res.status(500).json({ message: 'Error interno en la búsqueda.' });
    }
});

// Actualizar estado del usuario (Disponible, Ausente, Jugando)
app.post('/api/user/status', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La actualización de estado no está configurada.' });
    }
    const { status } = req.body;
    const validStatuses = ['Disponible', 'Ausente', 'Jugando'];

    if (!validStatuses.includes(status)) {
        return res.status(400).json({ message: 'Estado no válido.' });
    }

    try {
        const { error } = await supabaseAdmin
            .from('users')
            .update({ status })
            .eq('id', req.user.id);
        if (error) throw error;

        if (pusher) {
            pusher.trigger('user-status-channel', 'status-update', {
                userId: req.user.id,
                username: req.user.username,
                status
            }).catch(e => console.warn('Pusher status trigger failed:', e.message));
        }

        res.json({ success: true, status });
    } catch (err) {
        console.error('Error al actualizar status:', err);
        res.status(500).json({ message: 'Error al actualizar estado.' });
    }
});

// Actualizar perfil (Username, Avatar y Banner)
const profileUpload = upload.fields([
    { name: 'avatar_file', maxCount: 1 },
    { name: 'banner_file', maxCount: 1 }
]);

app.post(
    '/api/user/update_profile',
    loginRequired,
    (req, res, next) => profileUpload(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FIELD_VALUE') {
            return res.status(413).json({ message: 'La imagen enviada supera el límite permitido (5 MB).' });
        }
        return res.status(400).json({ message: 'No se pudo leer el archivo enviado.' });
    }),
    async (req, res) => {
        if (!supabaseAdmin) {
            return res.status(503).json({ message: 'La actualización de perfil no está configurada.' });
        }
        const { username, avatar_url, banner_url } = req.body;
        const updateData = {};

        if (username) {
            if (username.length > 16 || /\s/.test(username)) {
                return res.status(400).json({ message: 'El nombre de usuario no puede tener más de 16 caracteres ni espacios.' });
            }
            updateData.username = username;
            updateData.nickname = username;
        }

        if (avatar_url) {
            if (typeof avatar_url !== 'string' || avatar_url.length > 7 * 1024 * 1024) {
                return res.status(400).json({ message: 'La imagen de perfil excede el tamaño permitido.' });
            }
            const isRemoteAvatar = /^https:\/\//i.test(avatar_url);
            const dataUriMatch = avatar_url.match(/^data:image\/(png|jpeg|gif);base64,([a-z0-9+/]+={0,2})$/i);
            if (!isRemoteAvatar && !dataUriMatch) {
                return res.status(400).json({ message: 'La foto de perfil debe ser HTTPS o una imagen PNG, JPG o GIF válida.' });
            }
            if (dataUriMatch && Buffer.from(dataUriMatch[2], 'base64').length > 5 * 1024 * 1024) {
                return res.status(400).json({ message: 'La imagen de perfil no puede superar 5 MB.' });
            }
            updateData.profile_picture_url = avatar_url;
        }

        const avatarFile = req.files?.avatar_file?.[0] || null;
        const bannerFile = req.files?.banner_file?.[0] || null;

        // Si se subió avatar con Multer
        if (avatarFile) {
            if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(avatarFile.mimetype)) {
                return res.status(415).json({ message: 'El avatar debe ser PNG, JPG, GIF o WebP.' });
            }
            const base64Image = `data:${avatarFile.mimetype};base64,${avatarFile.buffer.toString('base64')}`;
            updateData.profile_picture_url = base64Image;
        }

        // Banner vacío = quitarlo de la cuenta (el móvil lo usa al pulsar QUITAR).
        if (typeof banner_url === 'string' && !bannerFile && banner_url.trim() === '') {
            updateData.banner_url = null;
        }

        // Validación de banner por URL / preset / data URI.
        // Las rutas locales viejas de la web se guardan como preset canónico.
        if (typeof banner_url === 'string' && banner_url.trim() && !bannerFile) {
            const rawBanner = banner_url.trim();
            const cleanBanner = normalizeBannerValue(rawBanner);
            if (rawBanner.length > 4.5 * 1024 * 1024) {
                return res.status(400).json({ message: 'El banner excede el tamaño permitido (3 MB).' });
            }
            const isPreset = /^preset:[a-z0-9_-]{1,40}$/i.test(cleanBanner);
            const isRemoteBanner = /^https:\/\//i.test(cleanBanner);
            const bannerDataMatch = cleanBanner.match(/^data:image\/(png|jpeg|gif|webp);base64,([a-z0-9+/]+={0,2})$/i);
            if (!isPreset && !isRemoteBanner && !bannerDataMatch) {
                return res.status(400).json({ message: 'El banner debe ser un preset válido, una URL HTTPS o una imagen PNG, JPG, GIF o WebP.' });
            }
            if (bannerDataMatch && Buffer.from(bannerDataMatch[2], 'base64').length > 3 * 1024 * 1024) {
                return res.status(400).json({ message: 'El banner no puede superar los 3 MB.' });
            }
            updateData.banner_url = cleanBanner;
        }

        // Si se subió archivo de banner con Multer (máx 3 MB)
        if (bannerFile) {
            const allowedBannerMimes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
            if (!allowedBannerMimes.includes(bannerFile.mimetype)) {
                return res.status(415).json({ message: 'El banner debe ser PNG, JPG, GIF o WebP.' });
            }
            if (bannerFile.size > 3 * 1024 * 1024) {
                return res.status(413).json({ message: 'El banner no puede superar los 3 MB.' });
            }

            let outBuffer = bannerFile.buffer;
            let outMime = bannerFile.mimetype;
            let outExt = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' })[outMime] || 'webp';

            // Optimizar imágenes estáticas con sharp; respetar GIF para no perder animación
            if (outMime !== 'image/gif') {
                try {
                    const img = sharp(bannerFile.buffer, { limitInputPixels: 16777216 });
                    const meta = await img.metadata();
                    if (!['png', 'jpeg', 'webp'].includes(meta.format)) {
                        return res.status(415).json({ message: 'El archivo de banner no es una imagen válida.' });
                    }
                    outBuffer = await img
                        .rotate()
                        .resize(1200, 600, { fit: 'inside', withoutEnlargement: true })
                        .webp({ quality: 84 })
                        .toBuffer();
                    outMime = 'image/webp';
                    outExt = 'webp';
                } catch {
                    return res.status(415).json({ message: 'El archivo de banner está dañado o no se puede procesar.' });
                }
            }

            // Intentar subir al almacenamiento de medios del panel; si no está disponible, guardar como data URI
            let storedUrl = null;
            if (supabaseAdmin.storage) {
                const objectPath = `user_${req.user.id}.${outExt}`;
                // Mismo bucket público que usa el móvil (SupabaseStorage.uploadBanner).
                const bucket = 'banners';
                const { error: upErr } = await supabaseAdmin.storage
                    .from(bucket)
                    .upload(objectPath, outBuffer, { contentType: outMime, upsert: true });
                if (!upErr) {
                    const { data: pubData } = supabaseAdmin.storage
                        .from(bucket)
                        .getPublicUrl(objectPath);
                    if (pubData?.publicUrl) {
                        storedUrl = `${pubData.publicUrl}?t=${Date.now()}`;
                    }
                } else {
                    console.warn('[Banners] Almacenamiento no disponible, usando data URI:', upErr.message);
                }
            }

            updateData.banner_url = storedUrl || `data:${outMime};base64,${outBuffer.toString('base64')}`;
        }

        if (Object.keys(updateData).length === 0) {
            return res.status(400).json({ message: 'No se recibieron cambios para guardar.' });
        }

        try {
            const { data: updatedUser, error } = await supabaseAdmin
                .from('users')
                .update(updateData)
                .eq('id', req.user.id)
                .select()
                .single();

            if (error) {
                if (isDuplicateError(error)) {
                    return res.status(409).json({ message: 'Ese nombre de usuario ya está en uso.' });
                }
                throw error;
            }
            updatedUser.avatar_url = updatedUser.profile_picture_url || `https://crafatar.com/avatars/${updatedUser.username}?size=100&overlay`;
            updatedUser.banner_url = updatedUser.banner_url || null;

            // Si cambió el username, generar nuevo JWT
            let newToken = null;
            if (username && username !== req.user.username) {
                newToken = jwt.sign({ id: req.user.id, username, role: updatedUser.role }, JWT_SECRET, { expiresIn: '7d' });
            }

            res.json({
                message: 'Perfil y banner actualizados con éxito.',
                user: updatedUser,
                token: newToken
            });
        } catch (err) {
            console.error('Error al actualizar perfil:', err);
            res.status(500).json({ message: 'Error al actualizar el perfil.' });
        }
    }
);

// Actualizar contraseña
app.post('/api/user/update_password', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La actualización de contraseña no está configurada.' });
    }
    const { current_password, new_password } = req.body;

    if (!current_password || !new_password) {
        return res.status(400).json({ message: 'Se requiere la contraseña actual y la nueva contraseña.' });
    }

    if (new_password.length < 6) {
        return res.status(400).json({ message: 'La nueva contraseña debe tener al menos 6 caracteres.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('password_hash')
            .eq('id', req.user.id)
            .single();

        if (error || !user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        const isMatch = await bcrypt.compare(current_password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: 'La contraseña actual es incorrecta.' });
        }

        const newHash = await bcrypt.hash(new_password, SALT_ROUNDS);
        const { error: updateError } = await supabaseAdmin
            .from('users')
            .update({ password_hash: newHash })
            .eq('id', req.user.id);
        if (updateError) throw updateError;

        res.json({ message: 'Contraseña actualizada correctamente.' });
    } catch (err) {
        console.error('Error al actualizar contraseña:', err);
        res.status(500).json({ message: 'Error al actualizar la contraseña.' });
    }
});

// Actualizar configuración de privacidad
app.post('/api/user/privacy', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La actualización de privacidad no está configurada.' });
    }
    const { show_online, allow_requests } = req.body;
    const updateData = {};

    if (typeof show_online === 'boolean') updateData.show_online = show_online;
    if (typeof allow_requests === 'boolean') updateData.allow_requests = allow_requests;

    try {
        const { error } = await supabaseAdmin
            .from('users')
            .update(updateData)
            .eq('id', req.user.id);
        if (error) throw error;

        res.json({ message: 'Ajustes de privacidad guardados.', privacy: updateData });
    } catch (err) {
        console.error('Error al guardar privacidad:', err);
        res.status(500).json({ message: 'Error al guardar ajustes de privacidad.' });
    }
});

// ========================================================
// --- GESTIÓN Y CAMBIO DE CORREO GMAIL EN EL DASHBOARD ---
// ========================================================

// 1. Verificar contraseña actual del usuario
app.post('/api/user/verify_password', loginRequired, async (req, res) => {
    const { password } = req.body;
    if (!password) {
        return res.status(400).json({ message: 'La contraseña es requerida.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('password_hash')
            .eq('id', req.user.id)
            .single();

        if (error || !user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: 'La contraseña actual es incorrecta.' });
        }

        res.json({ success: true, message: 'Contraseña validada correctamente.' });
    } catch (err) {
        console.error('Error en verify_password:', err);
        res.status(500).json({ message: 'Error interno al validar contraseña.' });
    }
});

// 2. Solicitar cambio de email: valida clave y envía OTP al nuevo Gmail
app.post('/api/user/request_email_change', loginRequired, async (req, res) => {
    const { current_password, new_email } = req.body;

    if (!current_password || !new_email) {
        return res.status(400).json({ message: 'Contraseña actual y nuevo correo Gmail son requeridos.' });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(new_email)) {
        return res.status(400).json({ message: 'El correo electrónico no tiene un formato válido.' });
    }

    try {
        const { data: user, error } = await supabase
            .from('users')
            .select('id, username, password_hash, email')
            .eq('id', req.user.id)
            .single();

        if (error || !user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        const isMatch = await bcrypt.compare(current_password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: 'La contraseña actual es incorrecta.' });
        }

        const normalizedNewEmail = new_email.trim().toLowerCase();

        // Generar código OTP de 6 dígitos
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();

        emailOtpStore.set(normalizedNewEmail, {
            code: otpCode,
            userId: user.id,
            username: user.username,
            expiresAt: Date.now() + 10 * 60 * 1000 // 10 minutos
        });

        try {
            await sendGLauncherVerificationEmail(
                normalizedNewEmail,
                otpCode,
                'Código de Confirmación para Nuevo Gmail',
                'Confirmación de Cambio de Correo',
                `Hola <strong>${user.username}</strong>, has solicitado vincular esta dirección de Gmail a tu cuenta de GLauncher. Usa el siguiente código para confirmar el cambio:`
            );
        } catch (mailError) {
            emailOtpStore.delete(normalizedNewEmail);
            console.error('Error al enviar el código de cambio de email:', mailError);
            return res.status(503).json({ message: 'No se pudo enviar el código de verificación en este momento. Intenta de nuevo más tarde.' });
        }

        res.json({ 
            success: true, 
            message: `Código enviado con éxito a ${normalizedNewEmail}. Revisa tu bandeja de entrada o carpeta de spam.` 
        });

    } catch (err) {
        console.error('Error en request_email_change:', err);
        res.status(500).json({ message: 'Error al enviar código al nuevo Gmail.' });
    }
});

// 3. Confirmar cambio de email con el OTP recibido en el nuevo Gmail
app.post('/api/user/confirm_email_change', loginRequired, async (req, res) => {
    const { new_email, code, password } = req.body;

    if (!new_email || !code) {
        return res.status(400).json({ message: 'Correo y código de verificación requeridos.' });
    }

    const normalizedNewEmail = new_email.trim().toLowerCase();
    const stored = emailOtpStore.get(normalizedNewEmail);

    if (!stored || stored.expiresAt < Date.now()) {
        return res.status(400).json({ message: 'El código de verificación ha expirado o no es válido.' });
    }

    if (String(stored.code) !== String(code).trim() || String(stored.userId) !== String(req.user.id)) {
        return res.status(401).json({ message: 'El código ingresado es incorrecto.' });
    }

    try {
        const { error: updateError } = await (supabaseAdmin || supabase)
            .from('users')
            .update({ email: normalizedNewEmail })
            .eq('id', req.user.id);

        if (updateError) throw updateError;

        emailOtpStore.delete(normalizedNewEmail);

        res.json({ 
            success: true, 
            message: '¡Tu correo Gmail ha sido actualizado correctamente!', 
            email: normalizedNewEmail 
        });

    } catch (err) {
        console.error('Error en confirm_email_change:', err);
        res.status(500).json({ message: 'Error al actualizar el correo en la base de datos.' });
    }
});

// Eliminar cuenta
app.post('/api/user/delete_account', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La eliminación segura de cuentas no está configurada.' });
    }
    const { password, security_code } = req.body;

    try {
        const { data: user, error } = await supabaseAdmin
            .from('users')
            .select('password_hash, security_code')
            .eq('id', req.user.id)
            .single();

        if (error || !user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        if (password) {
            const isMatch = await bcrypt.compare(password, user.password_hash);
            if (!isMatch) {
                return res.status(401).json({ message: 'Contraseña incorrecta.' });
            }
        }

        if (security_code && String(user.security_code) !== String(security_code)) {
            return res.status(401).json({ message: 'Código de seguridad incorrecto.' });
        }

        // Eliminar relaciones de amistad
        const { error: friendshipsError } = await supabaseAdmin.from('friendships').delete().or(`user_id_1.eq.${req.user.id},user_id_2.eq.${req.user.id}`);
        if (friendshipsError) throw friendshipsError;
        // Eliminar usuario
        const { error: deleteError } = await supabaseAdmin.from('users').delete().eq('id', req.user.id);
        if (deleteError) throw deleteError;

        res.json({ message: 'Cuenta eliminada exitosamente.' });
    } catch (err) {
        console.error('Error al eliminar cuenta:', err);
        res.status(500).json({ message: 'Error interno al eliminar la cuenta.' });
    }
});

// ==========================================
// --- RUTAS DE AMIGOS Y SOCIAL ---
// ==========================================

const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
const isValidMessageId = value => {
    const messageId = String(value ?? '');
    return /^[1-9]\d{0,18}$/.test(messageId) && BigInt(messageId) <= 9223372036854775807n;
};

// Obtener amigos y solicitudes
app.get('/api/friends', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las funciones de amistad no están configuradas.' });
    }
    const userId = req.user.id;

    try {
        // Intento 1: Traer con relaciones si PostgREST detectó las FKs
        let friendships = null;
        const resWithRel = await supabaseAdmin
            .from('friendships')
            .select(`
                id,
                status,
                user_id_1,
                user_id_2,
                user1:users!user_id_1(id, username, nickname, profile_picture_url, banner_url, status, role),
                user2:users!user_id_2(id, username, nickname, profile_picture_url, banner_url, status, role)
            `)
            .or(`user_id_1.eq.${userId},user_id_2.eq.${userId}`);

        if (!resWithRel.error && resWithRel.data) {
            friendships = resWithRel.data;
        } else {
            // Intento 2: Fallback plano (sin join forzado de PostgREST)
            const resPlain = await supabaseAdmin
                .from('friendships')
                .select('id, status, user_id_1, user_id_2')
                .or(`user_id_1.eq.${userId},user_id_2.eq.${userId}`);

            if (resPlain.error) {
                console.warn('Advertencia al consultar amistades:', resPlain.error.message);
                return res.status(500).json({ message: 'No se pudieron cargar las amistades.' });
            }

            const rawFriendships = resPlain.data || [];
            if (rawFriendships.length === 0) {
                return res.json({ friends: [], pending: [], sent: [] });
            }

            // Extraer IDs únicos de los otros usuarios
            const otherIds = [...new Set(rawFriendships.map(f => String(f.user_id_1) === String(userId) ? f.user_id_2 : f.user_id_1))];
            let { data: usersData, error: usersError } = await supabaseAdmin
                .from('users')
                .select('id, username, nickname, profile_picture_url, banner_url, status, role')
                .in('id', otherIds);
            if (isMissingBannerColumn(usersError)) {
                ({ data: usersData, error: usersError } = await supabaseAdmin
                    .from('users')
                    .select('id, username, nickname, profile_picture_url, status, role')
                    .in('id', otherIds));
            }
            if (usersError) throw usersError;

            const userMap = {};
            (usersData || []).forEach(u => { userMap[String(u.id)] = u; });

            friendships = rawFriendships.map(f => ({
                ...f,
                user1: String(f.user_id_1) === String(userId) ? null : userMap[String(f.user_id_1)],
                user2: String(f.user_id_2) === String(userId) ? null : userMap[String(f.user_id_2)]
            }));
        }

        const friends = [];
        const pending = [];
        const sent = [];

        (friendships || []).forEach(f => {
            const isUser1 = String(f.user_id_1) === String(userId);
            const otherUser = isUser1 ? f.user2 : f.user1;

            if (!otherUser) return;
            otherUser.avatar_url = otherUser.avatar_url || otherUser.profile_picture_url || `https://crafatar.com/avatars/${otherUser.username}?size=100&overlay`;
            otherUser.banner_url = otherUser.banner_url || null;

            if (f.status === 'accepted') {
                friends.push(otherUser);
            } else if (f.status === 'pending') {
                if (isUser1) {
                    sent.push(otherUser);
                } else {
                    pending.push(otherUser);
                }
            }
        });

        res.json({ friends, pending, sent });
    } catch (err) {
        console.error('Error en /api/friends:', err);
        res.status(500).json({ message: 'No se pudieron cargar las amistades.' });
    }
});

// Enviar solicitud de amistad
app.post('/api/friends/add', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las funciones de amistad no están configuradas.' });
    }
    const { username, friend_id } = req.body;
    const userId = req.user.id;

    try {
        let targetUser = null;
        if (friend_id) {
            const { data } = await supabaseAdmin.from('users').select('id, username').eq('id', friend_id).single();
            targetUser = data;
        } else if (username) {
            const { data } = await supabaseAdmin.from('users').select('id, username').eq('username', username).single();
            targetUser = data;
        }

        if (!targetUser) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        if (String(targetUser.id) === String(userId)) {
            return res.status(400).json({ message: 'No puedes agregarte a ti mismo como amigo.' });
        }

        // Comprobar si ya existe alguna relación en cualquier dirección
        const { data: existing, error: existingError } = await supabaseAdmin
            .from('friendships')
            .select('id, status, user_id_1, user_id_2')
            .or(`and(user_id_1.eq.${userId},user_id_2.eq.${targetUser.id}),and(user_id_1.eq.${targetUser.id},user_id_2.eq.${userId})`)
            .maybeSingle();
        if (existingError) throw existingError;

        if (existing) {
            if (existing.status === 'accepted') {
                return res.status(400).json({ message: `${targetUser.username} ya es tu amigo.` });
            }
            if (String(existing.user_id_1) === String(userId)) {
                return res.status(400).json({ message: 'Ya has enviado una solicitud a este usuario.' });
            } else {
                // Si la otra persona ya me había enviado solicitud, la aceptamos automáticamente
                const { error: acceptError } = await supabaseAdmin
                    .from('friendships')
                    .update({ status: 'accepted' })
                    .eq('id', existing.id);
                if (acceptError) throw acceptError;

                if (pusher) {
                    const payload = { by: { id: userId, username: req.user.username } };
                    pusher.trigger(`user-${targetUser.id}`, 'friend-accepted', payload).catch(() => {});
                    pusher.trigger('global-friends-channel', 'friend-updated', {}).catch(() => {});
                }
                return res.json({ message: `¡Solicitud mutua aceptada! Ahora eres amigo de ${targetUser.username}.` });
            }
        }

        // Insertar relación de amistad pendiente
        const { data, error } = await supabaseAdmin
            .from('friendships')
            .insert([{
                user_id_1: userId,
                user_id_2: targetUser.id,
                status: 'pending'
            }])
            .select()
            .single();

        if (error) {
            return res.status(400).json({ message: 'Error al registrar la solicitud de amistad.' });
        }

        // Notificar en tiempo real con Pusher (por ID y por username)
        if (pusher) {
            const payload = { from: { id: userId, username: req.user.username }, targetUsername: targetUser.username };
            pusher.trigger(`user-${targetUser.id}`, 'friend-request', payload).catch(e => console.warn('Pusher ID notify failed:', e.message));
            pusher.trigger(`user-${targetUser.username}`, 'friend-request', payload).catch(e => console.warn('Pusher username notify failed:', e.message));
            pusher.trigger('global-friends-channel', 'friend-updated', {}).catch(() => {});
        }

        res.json({ message: `Solicitud de amistad enviada a ${targetUser.username}.`, friendship: data });
    } catch (err) {
        console.error('Error al enviar solicitud de amistad:', err);
        res.status(500).json({ message: 'Error al enviar solicitud.' });
    }
});

// Aceptar solicitud de amistad
app.post('/api/friends/accept', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las funciones de amistad no están configuradas.' });
    }
    const { friend_id } = req.body;
    const userId = req.user.id;

    if (!isUuid(friend_id)) {
        return res.status(400).json({ message: 'Identificador de amistad no válido.' });
    }

    try {
        const { data, error } = await supabaseAdmin
            .from('friendships')
            .update({ status: 'accepted' })
            .eq('user_id_1', friend_id)
            .eq('user_id_2', userId)
            .select()
            .single();

        if (error || !data) {
            return res.status(404).json({ message: 'Solicitud no encontrada.' });
        }

        if (pusher) {
            const payload = { by: { id: userId, username: req.user.username } };
            pusher.trigger(`user-${friend_id}`, 'friend-accepted', payload).catch(e => console.warn('Pusher accept failed:', e.message));
            pusher.trigger('global-friends-channel', 'friend-updated', {}).catch(() => {});
        }

        res.json({ message: 'Solicitud de amistad aceptada.' });
    } catch (err) {
        console.error('Error al aceptar amistad:', err);
        res.status(500).json({ message: 'Error al aceptar la solicitud.' });
    }
});

// Eliminar amigo o rechazar solicitud
app.post('/api/friends/remove', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las funciones de amistad no están configuradas.' });
    }
    const { friend_id } = req.body;
    const userId = req.user.id;

    if (!isUuid(friend_id)) {
        return res.status(400).json({ message: 'Identificador de amistad no válido.' });
    }

    try {
        const { error } = await supabaseAdmin
            .from('friendships')
            .delete()
            .or(`and(user_id_1.eq.${userId},user_id_2.eq.${friend_id}),and(user_id_1.eq.${friend_id},user_id_2.eq.${userId})`);
        if (error) throw error;

        res.json({ message: 'Amigo eliminado correctamente.' });
    } catch (err) {
        console.error('Error al eliminar amigo:', err);
        res.status(500).json({ message: 'Error al procesar la solicitud.' });
    }
});

// ==========================================
// --- RUTAS DE GCHAT (MENSAJERÍA PRIVADA) ---
// ==========================================

async function isAcceptedFriendship(userId, friendId) {
    const { data, error } = await supabaseAdmin
        .from('friendships')
        .select('id')
        .eq('status', 'accepted')
        .or(`and(user_id_1.eq.${userId},user_id_2.eq.${friendId}),and(user_id_1.eq.${friendId},user_id_2.eq.${userId})`)
        .limit(1);
    if (error) throw error;
    return Boolean(data && data.length);
}

let gchatReplyColumnsWarningLogged = false;

function isMissingGChatReplyColumns(error) {
    const errorText = `${error?.message || ''} ${error?.details || ''}`;
    return ['42703', 'PGRST204', 'PGRST202'].includes(error?.code) &&
        /reply_to_(message_id|username|message)/i.test(errorText);
}

function logMissingGChatReplyColumns() {
    if (gchatReplyColumnsWarningLogged) return;
    gchatReplyColumnsWarningLogged = true;
    console.warn('Las columnas de respuestas de GChat no existen en Supabase; historial y mensajes normales seguirán funcionando. Aplica la migración 20261005_gchat_message_replies.sql para habilitar respuestas.');
}

function normalizeGChatMessage(message) {
    return {
        ...message,
        content: message.message,
        recipient_id: message.receiver_id,
        reply_to_message_id: message.reply_to_message_id ?? null,
        reply_to_username: message.reply_to_username ?? null,
        reply_to_message: message.reply_to_message ?? null
    };
}

// Obtener historial de mensajes con un amigo
app.get('/api/gchat/history/:friendId', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'GChat privado no está configurado.' });
    }
    const userId = req.user.id;
    const friendId = req.params.friendId;
    if (!isUuid(friendId)) {
        return res.status(400).json({ message: 'Identificador de amistad no válido.' });
    }

    try {
        if (!await isAcceptedFriendship(userId, friendId)) {
            return res.status(403).json({ message: 'Solo puedes abrir chats con amigos aceptados.' });
        }
        let { data: messages, error } = await supabaseAdmin
            .from('messages')
            .select('id, sender_id, receiver_id, sender_username, message, created_at, reply_to_message_id, reply_to_username, reply_to_message')
            .or(`and(sender_id.eq.${userId},receiver_id.eq.${friendId}),and(sender_id.eq.${friendId},receiver_id.eq.${userId})`)
            .order('created_at', { ascending: true })
            .limit(50);

        if (isMissingGChatReplyColumns(error)) {
            logMissingGChatReplyColumns();
            const legacyHistory = await supabaseAdmin
                .from('messages')
                .select('id, sender_id, receiver_id, sender_username, message, created_at')
                .or(`and(sender_id.eq.${userId},receiver_id.eq.${friendId}),and(sender_id.eq.${friendId},receiver_id.eq.${userId})`)
                .order('created_at', { ascending: true })
                .limit(50);
            messages = legacyHistory.data;
            error = legacyHistory.error;
        }
        if (error) throw error;
        return res.json((messages || []).map(normalizeGChatMessage));
    } catch (err) {
        console.error('Error al cargar historial de GChat:', err);
        return res.status(500).json({ message: 'No se pudo cargar el historial del chat.' });
    }
});

// Enviar mensaje a un amigo
app.post('/api/gchat/send/:recipientId', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'GChat privado no está configurado.' });
    }
    const senderId = req.user.id;
    const receiverId = req.params.recipientId;
    const message = req.body?.message ?? req.body?.content;
    const replyToMessageId = req.body?.replyToMessageId ?? null;

    if (!isUuid(receiverId)) {
        return res.status(400).json({ message: 'Identificador de amistad no válido.' });
    }
    if (typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ message: 'El mensaje no puede estar vacío.' });
    }
    const cleanMessage = message.trim();
    if (cleanMessage.length > 1000) {
        return res.status(400).json({ message: 'El mensaje no puede superar los 1000 caracteres.' });
    }
    if (replyToMessageId !== null && !isValidMessageId(replyToMessageId)) {
        return res.status(400).json({ message: 'El mensaje citado no es válido.' });
    }
    try {
        if (!await isAcceptedFriendship(senderId, receiverId)) {
            return res.status(403).json({ message: 'Solo puedes enviar mensajes a amigos aceptados.' });
        }
        let replySnapshot = null;
        if (replyToMessageId) {
            const { data: repliedMessage, error: replyError } = await supabaseAdmin
                .from('messages')
                .select('id, sender_id, receiver_id, sender_username, message')
                .eq('id', replyToMessageId)
                .or(`and(sender_id.eq.${senderId},receiver_id.eq.${receiverId}),and(sender_id.eq.${receiverId},receiver_id.eq.${senderId})`)
                .maybeSingle();
            if (replyError) throw replyError;
            if (!repliedMessage) {
                return res.status(400).json({ message: 'No puedes responder a un mensaje de otra conversación.' });
            }
            replySnapshot = {
                reply_to_message_id: repliedMessage.id,
                reply_to_username: repliedMessage.sender_username,
                reply_to_message: repliedMessage.message
            };
        }
        const insertRecord = {
            sender_id: senderId,
            receiver_id: receiverId,
            sender_username: req.user.username,
            message: cleanMessage,
            ...(replySnapshot || {})
        };
        const selectFields = replySnapshot
            ? 'id, sender_id, receiver_id, sender_username, message, created_at, reply_to_message_id, reply_to_username, reply_to_message'
            : 'id, sender_id, receiver_id, sender_username, message, created_at';
        const { data, error } = await supabaseAdmin
            .from('messages')
            .insert([insertRecord])
            .select(selectFields)
            .single();
        if (isMissingGChatReplyColumns(error)) {
            logMissingGChatReplyColumns();
            return res.status(503).json({
                message: 'Las respuestas del chat todavía no están habilitadas en la base de datos. El administrador debe aplicar la migración de respuestas.'
            });
        }
        if (error) throw error;

        const normalizedMessage = normalizeGChatMessage(data);
        const roomKey = [senderId, receiverId].sort().join('-');
        if (pusher) {
            pusher.trigger(`chat-${roomKey}`, 'new-message', normalizedMessage)
                .catch(e => console.warn('Pusher chat send failed:', e.message));
            pusher.trigger(`user-${receiverId}`, 'chat-notification', {
                from: req.user.username,
                senderId,
                message: normalizedMessage.message,
                content: normalizedMessage.content
            }).catch(e => console.warn('Pusher notify failed:', e.message));
        }
        return res.status(201).json(normalizedMessage);
    } catch (err) {
        console.error('Error al enviar mensaje de GChat:', err);
        return res.status(500).json({ message: 'No se pudo guardar el mensaje.' });
    }
});

// ==========================================
// --- RUTAS DE TIENDA Y RECOMPENSAS ---
// ==========================================

// ---------------------------------------------------------------------------
// Señalización de llamadas (WebRTC)
//
// El audio viaja directo entre los dos móviles (P2P); el servidor solo hace de
// cartero con las ofertas, respuestas y candidatos ICE. Cada usuario tiene una
// cola en memoria con caducidad de un minuto, así que si el otro está cerrado
// la llamada simplemente no entra. Además se avisa por Pusher para que el
// cliente pueda enterarse sin esperar al sondeo.
// ---------------------------------------------------------------------------
const callQueues = new Map(); // userId -> [{ id, from, username, type, payload, at }]
const CALL_SIGNAL_TTL_MS = 60 * 1000;
const CALL_SIGNAL_TYPES = ['offer', 'answer', 'ice', 'hangup'];

function queueCallSignal(userId, signal) {
    const now = Date.now();
    const list = (callQueues.get(userId) || []).filter(s => now - s.at < CALL_SIGNAL_TTL_MS);
    list.push(signal);
    // Tope defensivo: una llamada normal son unas decenas de señales.
    callQueues.set(userId, list.slice(-200));
}

app.post('/api/calls/signal', loginRequired, async (req, res) => {
    const to = req.body?.to;
    const type = req.body?.type;
    const payload = req.body?.payload ?? null;
    if (!isUuid(String(to || ''))) {
        return res.status(400).json({ message: 'Destino de la llamada no válido.' });
    }
    if (!CALL_SIGNAL_TYPES.includes(type)) {
        return res.status(400).json({ message: 'Tipo de señal no válido.' });
    }
    try {
        if (!await isAcceptedFriendship(req.user.id, to)) {
            return res.status(403).json({ message: 'Solo puedes llamar a amigos aceptados.' });
        }
        const signal = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            from: req.user.id,
            username: req.user.username,
            type,
            payload,
            at: Date.now()
        };
        queueCallSignal(to, signal);
        if (pusher) {
            pusher.trigger(`user-${to}`, 'call-signal', signal).catch(() => {});
        }
        return res.json({ ok: true });
    } catch (error) {
        console.error('Call signal error:', error);
        return res.status(500).json({ message: 'No se pudo enviar la señal de la llamada.' });
    }
});

app.get('/api/calls/pending', loginRequired, (req, res) => {
    const list = callQueues.get(req.user.id) || [];
    callQueues.delete(req.user.id);
    res.json({ signals: list });
});

app.post('/api/gameplay/heartbeat', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'La sincronización de juego no está configurada.' });
    }

    const userId = req.user.id;
    const now = Date.now();
    const previous = gameplayHeartbeats.get(userId);
    if (!previous) {
        gameplayHeartbeats.set(userId, now);
        return res.json({ success: true, added_seconds: 0 });
    }

    const elapsedSeconds = Math.floor((now - previous) / 1000);
    if (elapsedSeconds < 8) {
        return res.json({ success: true, added_seconds: 0 });
    }

    const addedSeconds = Math.min(elapsedSeconds, 30);
    try {
        const { data, error } = await supabaseAdmin.rpc('record_gameplay_time', {
            p_user_id: userId,
            p_seconds: addedSeconds
        });
        if (error) throw error;

        gameplayHeartbeats.set(userId, now);
        const result = Array.isArray(data) ? data[0] : data;
        return res.json({
            success: true,
            added_seconds: addedSeconds,
            gcoins_earned: result?.gcoins_earned || 0,
            gcoins: result?.gcoins,
            play_time_seconds: result?.play_time_seconds,
            xp: result?.xp,
            xp_earned: result?.xp_earned || 0
        });
    } catch (err) {
        console.error('Error al sincronizar tiempo de juego:', err);
        return res.status(500).json({ message: 'No se pudo guardar el progreso de juego.' });
    }
});

// Reclamar regalo diario (50 GCoins)
app.post('/api/shop/claim_daily_reward', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las recompensas seguras no están configuradas.' });
    }
    try {
        const { data, error } = await supabaseAdmin.rpc('claim_daily_gcoins', {
            p_user_id: req.user.id
        });
        if (error) throw error;

        const result = Array.isArray(data) ? data[0] : data;
        return res.json({ message: '¡Has reclamado 50 GCoins con éxito!', ...result });
    } catch (err) {
        if (err.message && err.message.includes('DAILY_REWARD_COOLDOWN')) {
            return res.status(429).json({ message: 'Ya reclamaste tu recompensa diaria. Vuelve en 24 horas.' });
        }
        console.error('Error al reclamar recompensa diaria:', err);
        return res.status(500).json({ message: 'Error al procesar la recompensa diaria.' });
    }
});

// Registrar premio de la ruleta
app.post('/api/shop/spin_roulette', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las recompensas seguras no están configuradas.' });
    }

    try {
        const roll = Math.random();
        const prize = roll < 0.55 ? 0 : roll < 0.82 ? 50 : roll < 0.97 ? 100 : 250;
        const { data, error } = await supabaseAdmin.rpc('spin_gcoins_roulette', {
            p_user_id: req.user.id,
            p_prize: prize
        });
        if (error) throw error;

        const result = Array.isArray(data) ? data[0] : data;
        return res.json({ message: `La ruleta otorgó ${prize} GCoins.`, prize, ...result });
    } catch (err) {
        if (err.message && err.message.includes('INSUFFICIENT_GCOINS')) {
            return res.status(400).json({ message: 'Necesitas 100 GCoins para girar la ruleta.' });
        }
        console.error('Error en giro de ruleta:', err);
        return res.status(500).json({ message: 'Error al procesar el premio de la ruleta.' });
    }
});

app.post('/api/shop/purchase', loginRequired, async (req, res) => {
    if (!supabaseAdmin) {
        return res.status(503).json({ message: 'Las compras seguras no están configuradas.' });
    }

    const itemId = typeof req.body.item_id === 'string' ? req.body.item_id : '';
    if (!itemId) {
        return res.status(400).json({ message: 'Artículo no válido.' });
    }

    try {
        const { data, error } = await supabaseAdmin.rpc('purchase_shop_cosmetic', {
            p_user_id: req.user.id,
            p_item_id: itemId
        });
        if (error) throw error;

        const result = Array.isArray(data) ? data[0] : data;
        return res.json({ success: true, item_id: itemId, ...result });
    } catch (err) {
        const message = String(err.message || '');
        if (message.includes('INSUFFICIENT_GCOINS')) {
            return res.status(400).json({ message: 'No tienes suficientes GCoins.' });
        }
        if (message.includes('COSMETIC_ALREADY_OWNED')) {
            return res.status(409).json({ message: 'Ya tienes este artículo.' });
        }
        if (message.includes('INVALID_COSMETIC')) {
            return res.status(400).json({ message: 'Artículo no válido.' });
        }
        console.error('Error al comprar artículo:', err);
        return res.status(500).json({ message: 'No se pudo completar la compra.' });
    }
});

// Obtener paquetes oficiales de GCoins
app.get('/api/shop/packages', (req, res) => {
    res.json([
        { id: 'pack-500', name: 'Pack Principiante', gcoins: 500, bonus: 0, price_usd: '1.99', popular: false, icon: 'fa-coins' },
        { id: 'pack-1500', name: 'Pack Aventurero', gcoins: 1500, bonus: 200, price_usd: '4.99', popular: true, icon: 'fa-gem' },
        { id: 'pack-5000', name: 'Pack Maestro PvP', gcoins: 5000, bonus: 1000, price_usd: '12.99', popular: false, icon: 'fa-fire' },
        { id: 'pack-12000', name: 'Pack Supremo', gcoins: 12000, bonus: 3500, price_usd: '24.99', popular: false, icon: 'fa-crown' }
    ]);
});

// ==========================================
// --- RUTAS DE ADMINISTRACIÓN ---
// ==========================================

app.get('/api/admin/users', loginRequired, adminRequired, async (req, res) => {
    try {
        const { data: users, error } = await supabase
            .from('users')
            .select('id, username, nickname, role, is_admin, created_at, gcoins, play_time_seconds, status')
            .order('created_at', { ascending: false });

        if (error) throw error;
        res.json(users);
    } catch (err) {
        console.error('Error al obtener usuarios para admin:', err);
        res.status(500).json({ message: 'Error al obtener usuarios.' });
    }
});

app.get('/api/admin/stats', loginRequired, adminRequired, async (req, res) => {
    try {
        const { count: totalUsers } = await supabase.from('users').select('*', { count: 'exact', head: true });
        res.json({
            total_users: totalUsers || 0,
            server_status: 'Online',
            version: '2.0.0'
        });
    } catch (err) {
        res.status(500).json({ message: 'Error al obtener estadísticas.' });
    }
});

// ==========================================
// --- DESCARGAS DEL LAUNCHER (CONTADOR) ---
// ==========================================
// Los botones de la web pasan por /download/:platform. El backend apunta al
// archivo real de GitHub, guarda el clic en Supabase y redirige. Si Supabase
// falla (o la tabla aún no existe) la descarga sigue funcionando igual.

const ENLACES_DESCARGA = Object.freeze({
    windows: 'https://github.com/ZYROVENT/GLauncher/releases/download/v1.1.0/GLauncher-Setup-1.1.0.exe',
    'windows-legacy': 'https://github.com/ZYROVENT/GLauncher/releases/download/v1.1.0/GLauncher-SetupWin78-1.1.0.exe',
    linux: 'https://github.com/ZYROVENT/GLauncher/releases/download/v1.1.0/glauncher1.1-linux.zip',
    android: 'https://github.com/ZYROVENT/GLauncher-Mobile/releases/download/v1.2/app-universal-release.apk'
});

const REPOS_GITHUB = ['ZYROVENT/GLauncher', 'ZYROVENT/GLauncher-Mobile'];
const cacheDescargas = { momento: 0, total: null };

function plataformaDesdeArchivo(nombre) {
    const n = String(nombre || '').toLowerCase();
    if (n.endsWith('.apk')) return 'android';
    if (n.includes('linux') || n.endsWith('.zip') || n.endsWith('.appimage')) return 'linux';
    if (n.includes('win') || n.includes('setup') || n.endsWith('.exe')) return 'windows';
    return 'otros';
}

// Suma los contadores reales de los assets publicados en GitHub. Se cachea
// media hora: la API pública limita a 60 peticiones por hora sin token.
async function descargasHistoricasGitHub() {
    if (cacheDescargas.total !== null && Date.now() - cacheDescargas.momento < 30 * 60 * 1000) {
        return cacheDescargas.total;
    }
    try {
        const respuestas = await Promise.all(REPOS_GITHUB.map((repo) =>
            fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
                headers: { 'User-Agent': 'GLauncher-Web', Accept: 'application/vnd.github+json' }
            }).then((r) => (r.ok ? r.json() : []))
        ));
        let total = 0;
        for (const releases of respuestas) {
            if (!Array.isArray(releases)) continue;
            for (const release of releases) {
                if (release.draft) continue;
                for (const asset of release.assets || []) {
                    total += Number(asset.download_count) || 0;
                }
            }
        }
        cacheDescargas.momento = Date.now();
        cacheDescargas.total = total;
        return total;
    } catch (err) {
        console.warn('[Descargas] No se pudo consultar GitHub:', err.message);
        return cacheDescargas.total;
    }
}

async function contarClicsDescarga(plataforma) {
    if (!supabaseAdmin) return 0;
    let consulta = supabaseAdmin
        .from('launcher_downloads')
        .select('*', { count: 'exact', head: true });
    if (plataforma) consulta = consulta.eq('platform', plataforma);
    const { count, error } = await consulta;
    if (error) throw error;
    return count || 0;
}

async function registrarDescarga(plataforma, datos = {}) {
    if (!supabaseAdmin) return false;
    const { error } = await supabaseAdmin.from('launcher_downloads').insert({
        platform: String(plataforma || 'otros').slice(0, 24),
        version: String(datos.version || '').slice(0, 32) || null,
        source: String(datos.source || 'web').slice(0, 40),
        user_agent: String(datos.userAgent || '').slice(0, 300)
    });
    if (error) throw error;
    return true;
}

// La web avisa de cada clic con un POST ligero: así el archivo se descarga
// directo de GitHub y no depende de que el backend esté despierto.
app.post('/api/downloads/track', async (req, res) => {
    const plataforma = String(req.body?.platform || '').toLowerCase();
    if (!plataforma) {
        return res.status(400).json({ message: 'Falta la plataforma.' });
    }

    try {
        await registrarDescarga(plataforma, {
            version: req.body?.version,
            source: req.body?.source,
            userAgent: req.headers['user-agent']
        });
    } catch (err) {
        console.warn('[Descargas] No se pudo registrar el clic:', err.message);
    }

    // Siempre 204: el contador es best-effort y el navegador va a lo suyo.
    return res.status(204).end();
});

// Enlace alternativo que cuenta y redirige. Ej.: /download/android?src=home
app.get('/download/:platform', async (req, res) => {
    const plataforma = String(req.params.platform || '').toLowerCase();
    const destino = ENLACES_DESCARGA[plataforma];
    if (!destino) {
        return res.status(404).json({ message: 'Plataforma de descarga no válida.' });
    }

    try {
        await registrarDescarga(plataforma, {
            version: req.query.v,
            source: req.query.src,
            userAgent: req.headers['user-agent']
        });
    } catch (err) {
        // Nunca se corta una descarga por el contador.
        console.warn('[Descargas] No se pudo registrar el clic:', err.message);
    }

    return res.redirect(302, destino);
});

// Estadísticas públicas de la portada.
app.get('/api/stats/downloads', async (req, res) => {
    const vacio = {
        ready: false,
        total: 0,
        tracked: 0,
        by_platform: { android: 0, windows: 0, linux: 0 },
        users: 0,
        updated_at: new Date().toISOString()
    };

    try {
        const historicas = await descargasHistoricasGitHub();

        let clics = 0;
        let porPlataforma = { android: 0, windows: 0, linux: 0 };
        let usuarios = 0;

        if (supabaseAdmin) {
            try {
                const [android, windows, linux, users] = await Promise.all([
                    contarClicsDescarga('android'),
                    contarClicsDescarga('windows'),
                    contarClicsDescarga('linux'),
                    supabaseAdmin.from('users').select('*', { count: 'exact', head: true })
                ]);
                porPlataforma = { android, windows, linux };
                clics = android + windows + linux;
                usuarios = users.count || 0;
            } catch (dbErr) {
                console.warn('[Descargas] Supabase no disponible para estadísticas:', dbErr.message);
            }
        }

        // GitHub es la fuente oficial de descargas de los archivos publicados;
        // si la API no responde se usa lo registrado por la web en Supabase.
        const total = (historicas === null) ? clics : Math.max(historicas, clics);

        return res.json({
            ready: historicas !== null || clics > 0,
            total,
            tracked: clics,
            by_platform: porPlataforma,
            users: usuarios,
            updated_at: new Date().toISOString()
        });
    } catch (err) {
        console.error('[Descargas] Error al calcular estadísticas:', err.message);
        return res.status(200).json(vacio);
    }
});

module.exports = { app, loginRequired, adminRequired, publicEndpoint };