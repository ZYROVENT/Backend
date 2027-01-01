const http = require('http');
const { app } = require('./middleware.js');
const gmusicRoutes = require('./gmusicmb.js'); // Búsqueda antigua (web)
const musicRoutes = require('./music.js');       // GMusic para el launcher
const skinsRoutes = require('./skins.js');       // Skins de GLauncher (Java Agent)
const { attachRelay } = require('./relay.js');   // LAN Relay WebSocket

const PORT = process.env.PORT || 3000;

// ── Rutas HTTP ────────────────────────────────────────────────────────────────
// Búsqueda de la web: /search/api?q=cancion
app.use('/search', gmusicRoutes);

// Música del launcher: búsqueda, resolución y streaming.
app.use('/api/music', musicRoutes);

// Skins personalizadas de GLauncher: /api/skins/:username
app.use(skinsRoutes);

// ── Servidor HTTP (compartido con WebSocket) ──────────────────────────────────
const server = http.createServer(app);

// ── Relay LAN WebSocket en /relay ─────────────────────────────────────────────
attachRelay(server, app);

// ── Arrancar ──────────────────────────────────────────────────────────────────
server.listen(PORT, () => {
    console.log(`🚀 Server escuchando en puerto ${PORT}`);
    console.log(`🎵 API GMusic disponible en: /search/api`);
    console.log(`🎧 GMusic launcher disponible en: /api/music/search?q=...`);
    console.log(`🎮 LAN Relay WebSocket en: wss://<host>/relay`);
    console.log(`📡 Estado del relay en: /relay/status`);
});
