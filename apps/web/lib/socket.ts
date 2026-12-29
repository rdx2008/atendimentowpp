'use client';

import { io, type Socket } from 'socket.io-client';
import { refreshAccessToken } from './api';

/**
 * Socket.IO conecta diretamente na API (PUBLIC_API_URL, lido em runtime).
 * Autentica pelo access token no handshake; após cada refresh reconecta com o novo token.
 */
let socket: Socket | null = null;
let socketUrl: string | null = null;
let lastConnectAt = 0;
let refreshing = false;

export function getSocket(): Socket | null {
  return socket;
}

export function connectSocket(url: string, token: string): Socket {
  if (socket && socketUrl === url) {
    const current = (socket.auth as { token?: string } | undefined)?.token;
    if (current !== token || !socket.connected) {
      socket.auth = { token };
      socket.disconnect();
      lastConnectAt = Date.now();
      socket.connect();
    }
    return socket;
  }
  disconnectSocket();
  socketUrl = url;
  socket = io(url, {
    path: '/socket.io',
    auth: { token },
    transports: ['websocket', 'polling'],
    withCredentials: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });
  lastConnectAt = Date.now();

  const renew = async () => {
    // Evita laço: só renova se a conexão atual durou algum tempo.
    if (refreshing || Date.now() - lastConnectAt < 15000) return;
    refreshing = true;
    try {
      await refreshAccessToken(); // o listener de token reconecta
    } finally {
      refreshing = false;
    }
  };

  socket.on('disconnect', (reason) => {
    // O servidor derruba o socket quando o token expira.
    if (reason === 'io server disconnect') void renew();
  });
  socket.on('auth_error', () => void renew());
  return socket;
}

export function disconnectSocket() {
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }
  socket = null;
  socketUrl = null;
}
