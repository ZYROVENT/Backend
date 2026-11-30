/**
 * GLauncher LAN Relay — WebSocket
 * Se adjunta al servidor HTTP de Express (server.js).
 *
 * Ruta WS:  wss://glauncher-api.onrender.com/relay
 * Health:   https://glauncher-api.onrender.com/relay/status
 *
 * Protocolo:
 *  - Host  → query: ?role=host
 *    · Recibe JSON: { type:"room", code:"ABCD12" }
 *    · Recibe JSON: { type:"peer", peerId:"<uuid>" }  cuando llega un jugador
 *    · Recibe JSON: { type:"peer_left", peerId:"<uuid>" }
 *    · Envía frames binarios: peerId(36 bytes UTF-8) + payload MC
 *
 *  - Jugador → query: ?role=join&room=CODE
 *    · Recibe JSON: { type:"joined", peerId:"<uuid>" }
 *    · Recibe frames binarios: payload directo del host
 *    · Envía frames binarios: serán reenviados al host con framing peerId
 */

const { WebSocketServer } = require('ws');
const { randomUUID } = require('crypto');

// rooms: code → { host: ws, peers: Map<peerId, ws> }
const rooms = new Map();

function makeCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return rooms.has(code) ? makeCode() : code;
}

function send(ws, obj) {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

/**
 * Adjunta el WebSocketServer al servidor HTTP de Express.
 * @param {import('http').Server} httpServer  El server que devuelve app.listen()
 * @param {import('express').Express} app     La app Express (para el endpoint /relay/status)
 */
function attachRelay(httpServer, app) {
    // Endpoint REST de estado (opcional, útil para monitoreo)
    app.get('/relay/status', (req, res) => {
        res.json({
            service: 'GLauncher LAN Relay',
            rooms: rooms.size,
            peers: [...rooms.values()].reduce((acc, r) => acc + r.peers.size, 0),
            uptime: Math.floor(process.uptime())
        });
    });

    const wss = new WebSocketServer({ server: httpServer, path: '/relay' });

    wss.on('connection', (ws, req) => {
        const url = new URL(req.url, 'http://localhost');
        const role = url.searchParams.get('role');

        if (role === 'host') {
            handleHost(ws);
        } else if (role === 'join') {
            const code = (url.searchParams.get('room') || '').toUpperCase().trim();
            handleJoin(ws, code);
        } else {
            ws.close(1008, 'role inválido: usa ?role=host o ?role=join&room=CODIGO');
        }
    });

    console.log('🎮 GLauncher LAN Relay adjuntado en /relay');
}

// ——— HOST ———————————————————————————————————————————
function handleHost(ws) {
    const code = makeCode();
    const peers = new Map();
    rooms.set(code, { host: ws, peers });
    console.log(`[Relay] Nueva sala: ${code}`);

    send(ws, { type: 'room', code });

    ws.on('message', (data, isBinary) => {
        if (!isBinary || data.length < 37) return;
        // Framing: peerId(36 bytes) + payload → reenviar al peer destino
        const peerId = data.slice(0, 36).toString('utf8');
        const payload = data.slice(36);
        const peerWs = peers.get(peerId);
        if (peerWs && peerWs.readyState === 1) {
            peerWs.send(payload, { binary: true });
        }
    });

    ws.on('close', () => {
        console.log(`[Relay] Host cerró sala ${code}`);
        rooms.delete(code);
        for (const [, peerWs] of peers) peerWs.close(1001, 'host desconectado');
    });

    ws.on('error', () => rooms.delete(code));
}

// ——— JUGADOR ————————————————————————————————————————
function handleJoin(ws, code) {
    const room = rooms.get(code);
    if (!room) {
        send(ws, { type: 'error', message: `Sala "${code}" no encontrada` });
        ws.close(1008, 'sala no encontrada');
        return;
    }

    const peerId = randomUUID();
    room.peers.set(peerId, ws);
    console.log(`[Relay] Jugador ${peerId.slice(0, 8)} → sala ${code}`);

    send(ws, { type: 'joined', peerId });
    if (room.host.readyState === 1) send(room.host, { type: 'peer', peerId });

    ws.on('message', (data, isBinary) => {
        const freshRoom = rooms.get(code);
        if (!freshRoom || freshRoom.host.readyState !== 1) return;
        if (isBinary) {
            // Framing: peerId(36) + data para que el host identifique al jugador
            const peerBuf = Buffer.from(peerId, 'utf8');
            freshRoom.host.send(Buffer.concat([peerBuf, data]), { binary: true });
        }
    });

    ws.on('close', () => {
        console.log(`[Relay] Jugador ${peerId.slice(0, 8)} salió de sala ${code}`);
        room.peers.delete(peerId);
        if (room.host.readyState === 1) send(room.host, { type: 'peer_left', peerId });
    });

    ws.on('error', () => room.peers.delete(peerId));
}

module.exports = { attachRelay };
