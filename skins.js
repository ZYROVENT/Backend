// skins.js — Endpoints de skins personalizadas para usuarios de GLauncher
// Montar en server.js con: app.use(require('./skins'));
const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const SKINS_DIR = path.join(__dirname, 'uploads', 'skins');
fs.mkdirSync(SKINS_DIR, { recursive: true });

function safeName(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 32);
}

// GET /api/skins/:username — Devuelve la PNG de la skin si el usuario de GLauncher tiene una
router.get('/api/skins/:username', (req, res) => {
  const user = safeName(req.params.username);
  if (!user) return res.status(400).json({ error: 'Usuario inválido' });
  const file = path.join(SKINS_DIR, `${user}.png`);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Skin no encontrada' });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.sendFile(file);
});

// GET /api/skins/:username/meta — Metadatos JSON para el Java Agent (url + modelo)
router.get('/api/skins/:username/meta', (req, res) => {
  const user = safeName(req.params.username);
  if (!user) return res.status(400).json({ error: 'Usuario inválido' });
  const file = path.join(SKINS_DIR, `${user}.png`);
  if (!fs.existsSync(file)) return res.status(404).json({ found: false });
  const stat = fs.statSync(file);
  res.json({
    found: true,
    username: user,
    url: `${req.protocol}://${req.get('host')}/api/skins/${user}?v=${Math.floor(stat.mtimeMs)}`,
    model: 'classic'
  });
});

// POST /api/skins/:username — Sube la skin en base64 ({ pngBase64 })
router.post('/api/skins/:username', express.json({ limit: '2mb' }), (req, res) => {
  const user = safeName(req.params.username);
  if (!user) return res.status(400).json({ error: 'Usuario inválido' });
  const b64 = String(req.body?.pngBase64 || '').replace(/^data:image\/png;base64,/, '');
  if (!b64) return res.status(400).json({ error: 'Falta pngBase64' });
  const buf = Buffer.from(b64, 'base64');
  // Validación mínima PNG signature (89 50 4E 47)
  if (buf.length < 64 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4E || buf[3] !== 0x47) {
    return res.status(400).json({ error: 'El archivo no es un PNG válido' });
  }
  const file = path.join(SKINS_DIR, `${user}.png`);
  fs.writeFileSync(file, buf);
  res.json({ ok: true, username: user, size: buf.length });
});

module.exports = router;
