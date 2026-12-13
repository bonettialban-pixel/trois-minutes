const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const ROUND = Number(process.env.ROUND_SECONDS) || 180;
const VOTE = Number(process.env.VOTE_SECONDS) || 20;

// Créneau quotidien (réglable par variables d'environnement)
const ZONE = process.env.TIME_ZONE || 'Europe/Paris';
const OPEN = Number(process.env.OPEN_HOUR ?? 21);
const CLOSE = Number(process.env.CLOSE_HOUR ?? 22);
const ALWAYS = process.env.ALWAYS_OPEN === '1';
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function status() {
  const [h, m, s] = clock.format(new Date()).split(':').map(Number);
  const since = (h * 3600 + m * 60 + s - OPEN * 3600 + 86400) % 86400;
  const length = ((CLOSE - OPEN + 24) % 24) * 3600;
  return { open: ALWAYS || since < length, seconds: 86400 - since, from: OPEN, to: CLOSE, always: ALWAYS };
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4096 });
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const queue = [];
// Priorité à la même région ; après REGION_WAIT secondes, on associe avec n'importe qui
const REGIONS = new Set(["Auvergne-Rhône-Alpes", "Bourgogne-Franche-Comté", "Bretagne", "Centre-Val de Loire", "Corse", "Grand Est", "Hauts-de-France", "Île-de-France", "Normandie", "Nouvelle-Aquitaine", "Occitanie", "Pays de la Loire", "Provence-Alpes-Côte d'Azur", "Outre-mer", "Belgique", "Suisse", "Québec", "Ailleurs"]);
const REGION_WAIT = Number(process.env.REGION_WAIT ?? 10) * 1000;
// Compteur : au plus un envoi à tous par seconde (sinon le serveur s'effondre avec la foule)
let shown = 0;
setInterval(() => {
  const n = io.engine.clientsCount;
  if (n !== shown) io.emit('online', (shown = n));
}, 1000);
const clean = (v, max) => String(v ?? '').trim().slice(0, max);

function end(room, reason) {
  if (room.over) return;
  room.over = true;
  clearTimeout(room.timer);
  for (const s of room.users) {
    s.data.room = null;
    s.emit('ended', { reason });
  }
}

function match(a, b) {
  const room = { users: [a, b], phase: 'chat', votes: new Map(), contacts: new Map(), over: false };
  for (const [me, other] of [[a, b], [b, a]]) {
    me.data.room = room;
    me.emit('matched', { name: other.data.name, region: other.data.region, seconds: ROUND });
  }
  room.timer = setTimeout(() => {
    room.phase = 'vote';
    room.users.forEach(s => s.emit('vote', { seconds: VOTE }));
    // Pas de réponse = « Partir »
    room.timer = setTimeout(() => end(room, 'no-match'), VOTE * 1000);
  }, ROUND * 1000);
}

const allowed = (a, b) => !a.data.blocked.has(b.id) && !b.data.blocked.has(a.id);
const sameZone = (a, b) => !a.data.region || !b.data.region || a.data.region === b.data.region;
const patient = s => Date.now() - s.data.since >= REGION_WAIT;

setInterval(() => {
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i];
    const j = queue.findIndex((b, k) => k > i && allowed(a, b) && (sameZone(a, b) || patient(a) || patient(b)));
    if (j < 0) continue;
    const [b] = queue.splice(j, 1);
    queue.splice(i--, 1);
    match(a, b);
  }
}, 1000);

function leave(socket, reason = 'left') {
  const i = queue.indexOf(socket);
  if (i >= 0) queue.splice(i, 1);
  if (socket.data.room) end(socket.data.room, reason);
}

// À l'ouverture et à la fermeture, prévenir tout le monde.
// Les discussions déjà commencées continuent après la fermeture.
let wasOpen = status().open;
setInterval(() => {
  const now = status();
  if (now.open === wasOpen) return;
  wasOpen = now.open;
  if (!now.open) queue.length = 0;
  io.emit('status', now);
}, 1000);

io.on('connection', socket => {
  socket.emit('status', status());
  socket.data.blocked = new Set();
  socket.emit('online', io.engine.clientsCount);

  socket.on('find', data => {
    const name = clean(data?.name, 20) || 'Anonyme';
    if (data?.adult !== true || socket.data.room || queue.includes(socket)) return;
    if (!status().open) return socket.emit('status', status());
    socket.data.name = name;
    socket.data.region = REGIONS.has(data?.region) ? data.region : '';
    socket.data.since = Date.now();
    // D'abord la même région, puis quelqu'un qui attend depuis assez longtemps
    let i = queue.findIndex(w => allowed(w, socket) && sameZone(w, socket));
    if (i < 0) i = queue.findIndex(w => allowed(w, socket) && patient(w));
    if (i >= 0) match(queue.splice(i, 1)[0], socket);
    else {
      queue.push(socket);
      socket.emit('waiting');
    }
  });

  socket.on('message', text => {
    const room = socket.data.room;
    const body = clean(text, 500);
    const now = Date.now();
    if (!room || room.phase === 'vote' || !body || now - (socket.data.last || 0) < 400) return;
    socket.data.last = now;
    room.users.forEach(s => s.emit('message', { mine: s === socket, body }));
  });

  socket.on('typing', () => {
    socket.data.room?.users.filter(s => s !== socket).forEach(s => s.emit('typing'));
  });

  socket.on('decide', choice => {
    const room = socket.data.room;
    if (!room || room.phase !== 'vote' || room.votes.has(socket.id)) return;
    room.votes.set(socket.id, choice === 'stay');
    // Le vote de l'autre reste secret tant que les deux n'ont pas répondu
    if (room.votes.size < 2) return;
    if ([...room.votes.values()].every(Boolean)) {
      clearTimeout(room.timer);
      room.phase = 'free';
      room.users.forEach(s => s.emit('connected'));
    } else end(room, 'no-match');
  });

  // Échange de contacts : rien n'est transmis tant que les deux n'ont pas partagé
  socket.on('share', data => {
    const room = socket.data.room;
    if (!room || room.phase !== 'free' || room.contacts.has(socket.id)) return;
    const network = ['Instagram', 'Discord', 'Snapchat'].find(n => n === data?.network);
    const handle = clean(data?.handle, 33).replace(/^@/, '');
    if (!network || !/^[\w.-]{2,32}$/.test(handle)) return socket.emit('share-error');
    room.contacts.set(socket.id, { network, handle });
    if (room.contacts.size < 2) return socket.emit('share-wait');
    for (const s of room.users) {
      const other = room.users.find(u => u !== s);
      s.emit('contact', room.contacts.get(other.id));
    }
  });

  socket.on('report', () => {
    const room = socket.data.room;
    if (!room) return;
    const other = room.users.find(s => s !== socket);
    socket.data.blocked.add(other.id);
    console.warn(`[signalement] ${new Date().toISOString()} ${socket.id} -> ${other.id} (${other.data.name})`);
    end(room, 'left');
  });

  socket.on('leave', () => leave(socket));
  socket.on('disconnect', () => { leave(socket); });
});

server.listen(PORT, () => console.log(`Trois Minutes : http://localhost:${PORT}`));
