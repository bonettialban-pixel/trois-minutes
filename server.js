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
  const room = { users: [a, b], phase: 'chat', votes: new Map(), over: false };
  for (const [me, other] of [[a, b], [b, a]]) {
    me.data.room = room;
    me.emit('matched', { name: other.data.name, seconds: ROUND });
  }
  room.timer = setTimeout(() => {
    room.phase = 'vote';
    room.users.forEach(s => s.emit('vote', { seconds: VOTE }));
    // Pas de réponse = « Partir »
    room.timer = setTimeout(() => end(room, 'no-match'), VOTE * 1000);
  }, ROUND * 1000);
}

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
    // Première personne en file qui n'est pas bloquée (dans un sens ou l'autre)
    const i = queue.findIndex(w => !w.data.blocked.has(socket.id) && !socket.data.blocked.has(w.id));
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
