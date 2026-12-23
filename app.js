/* CHATTING JUNCTION - Zero-Database Ephemeral Realtime Engine */
(() => {
  const SUPABASE_URL = 'https://mcvzgdcjnmyufgfjuzno.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_avO0JHbLtXsYZj8GJcjMYQ_5W5Q6ypq';

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    realtime: { params: { eventsPerSecond: 10 } }
  });

  // Invisible ephemeral in-memory ID (never shown, never stored)
  const myId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  // State
  let lobbyChannel = null;
  let roomChannel = null;
  let currentRoomId = null;
  let joinedLobbyAt = 0;
  let isMatched = false;
  let isConnecting = false;
  let messages = []; // strictly in-memory, wiped on skip/disconnect

  // Typing & context state
  let lastTypingSent = 0;
  let remoteTypingTimer = null;
  let replyTarget = null; // { id, sender, text }
  let editTargetId = null;
  let activeMenuMsgId = null;
  let isUserScrolledUp = false;

  // DOM Elements
  const splash = document.getElementById('splash-screen');
  const homeView = document.getElementById('home-view');
  const chatView = document.getElementById('chat-view');
  const btnStart = document.getElementById('btn-start-chat');
  const btnSkip = document.getElementById('btn-skip');
  const btnDisconnect = document.getElementById('btn-disconnect');
  const btnFindNew = document.getElementById('btn-find-new');
  const statusPill = document.getElementById('status-pill');
  const statusText = document.getElementById('status-text');
  const chatMessages = document.getElementById('chat-messages');
  const searchingBanner = document.getElementById('searching-banner');
  const disconnectedBanner = document.getElementById('disconnected-banner');
  const btnNewMsg = document.getElementById('btn-new-msg');
  const typingBar = document.getElementById('typing-bar');
  const contextBar = document.getElementById('context-bar');
  const contextLabel = document.getElementById('context-label');
  const contextText = document.getElementById('context-text');
  const btnCancelContext = document.getElementById('btn-cancel-context');
  const msgInput = document.getElementById('msg-input');
  const btnSend = document.getElementById('btn-send');
  const menuBackdrop = document.getElementById('msg-menu-backdrop');
  const menuReply = document.getElementById('menu-reply');
  const menuEdit = document.getElementById('menu-edit');
  const menuUnsend = document.getElementById('menu-unsend');
  const menuCancel = document.getElementById('menu-cancel');
  const toastEl = document.getElementById('toast');

  // ===== HELPERS =====
  function buzz(ms = 10) {
    if (navigator.vibrate) {
      try { navigator.vibrate(ms); } catch (_) {}
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    if (!msg) return;
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2400);
  }

  function setStatus(state, label) {
    statusPill.className = `status-pill ${state}`;
    statusText.textContent = label;
  }

  function setInputEnabled(enabled) {
    msgInput.disabled = !enabled;
    btnSend.disabled = !enabled;
    if (enabled) msgInput.focus();
  }

  function clearContext() {
    replyTarget = null;
    editTargetId = null;
    contextBar.classList.add('hidden');
    msgInput.placeholder = 'Say something nice...';
  }

  function wipeChatMemoryAndDOM() {
    messages = [];
    clearContext();
    typingBar.classList.add('hidden');
    btnNewMsg.classList.add('hidden');
    // Remove all message rows & system pills while preserving state cards
    Array.from(chatMessages.children).forEach((child) => {
      if (child !== searchingBanner && child !== disconnectedBanner) {
        child.remove();
      }
    });
  }

  function scrollToBottom(force = false) {
    if (force || !isUserScrolledUp) {
      chatMessages.scrollTop = chatMessages.scrollHeight;
      btnNewMsg.classList.add('hidden');
    } else {
      btnNewMsg.classList.remove('hidden');
    }
  }

  function addSystemPill(text) {
    const pill = document.createElement('div');
    pill.className = 'sys-pill';
    pill.textContent = text;
    chatMessages.appendChild(pill);
    scrollToBottom(true);
  }

  // ===== SPLASH SCREEN (2.0s) =====
  setTimeout(() => {
    splash.classList.add('fade-out');
    setTimeout(() => splash.remove(), 480);
  }, 1900);

  // ===== MATCHMAKING LOBBY =====
  async function leaveLobby() {
    if (lobbyChannel) {
      try { await sb.removeChannel(lobbyChannel); } catch (_) {}
      lobbyChannel = null;
    }
  }

  async function leaveRoom(notifyPeer = true) {
    if (roomChannel) {
      if (notifyPeer && isMatched) {
        try {
          await roomChannel.send({
            type: 'broadcast',
            event: 'stranger_left',
            payload: { from: myId }
          });
        } catch (_) {}
      }
      try { await sb.removeChannel(roomChannel); } catch (_) {}
      roomChannel = null;
    }
    currentRoomId = null;
    isMatched = false;
  }

  async function startSearching() {
    if (isConnecting) return;
    isConnecting = true;

    await leaveRoom(true);
    await leaveLobby();
    wipeChatMemoryAndDOM();

    homeView.classList.remove('active');
    chatView.classList.add('active');
    disconnectedBanner.classList.add('hidden');
    searchingBanner.classList.remove('hidden');
    setStatus('searching', 'Searching...');
    setInputEnabled(false);

    joinedLobbyAt = Date.now();
    lobbyChannel = sb.channel('global_waiting_lobby', {
      config: { presence: { key: myId } }
    });

    lobbyChannel
      .on('presence', { event: 'sync' }, () => {
        if (isMatched || !lobbyChannel) return;
        const state = lobbyChannel.presenceState();
        const peers = Object.keys(state)
          .map((key) => ({
            id: key,
            joinedAt: state[key][0]?.joinedAt || 0
          }))
          .sort((a, b) => (a.joinedAt - b.joinedAt) || a.id.localeCompare(b.id));

        if (peers.length < 2) return;

        // Deterministic pairing: only index 0 initiates offer to index 1
        if (peers[0].id === myId) {
          const targetPeer = peers[1].id;
          const roomId = `room_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          lobbyChannel.send({
            type: 'broadcast',
            event: 'match_offer',
            payload: { from: myId, to: targetPeer, roomId }
          });
        }
      })
      .on('broadcast', { event: 'match_offer' }, ({ payload }) => {
        if (isMatched || !payload) return;
        if (payload.to === myId) {
          // Accept offer and join room
          lobbyChannel.send({
            type: 'broadcast',
            event: 'match_accept',
            payload: { from: myId, to: payload.from, roomId: payload.roomId }
          });
          enterPrivateRoom(payload.roomId);
        }
      })
      .on('broadcast', { event: 'match_accept' }, ({ payload }) => {
        if (isMatched || !payload) return;
        if (payload.to === myId) {
          enterPrivateRoom(payload.roomId);
        }
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          isConnecting = false;
          await lobbyChannel.track({ joinedAt: joinedLobbyAt });
        }
      });
  }

  async function enterPrivateRoom(roomId) {
    if (isMatched) return;
    isMatched = true;
    currentRoomId = roomId;

    await leaveLobby();

    searchingBanner.classList.add('hidden');
    disconnectedBanner.classList.add('hidden');
    setStatus('connected', 'Connected');
    setInputEnabled(true);
    buzz(18);
    addSystemPill('✨ You are now chatting with a random stranger!');

    roomChannel = sb.channel(roomId, {
      config: { presence: { key: myId } }
    });

    roomChannel
      .on('broadcast', { event: 'chat_msg' }, ({ payload }) => {
        if (!payload || payload.from === myId) return;
        const clean = window.ChatGuard.sanitizeIncoming(payload.text);
        if (!clean) return;

        const msgObj = {
          id: payload.id,
          sender: 'them',
          text: clean,
          replyTo: payload.replyTo || null,
          edited: false
        };
        messages.push(msgObj);
        renderMessage(msgObj);
        hideRemoteTyping();

        // Send delivered & seen signal
        roomChannel.send({
          type: 'broadcast',
          event: 'msg_seen',
          payload: { from: myId, msgId: payload.id }
        });
      })
      .on('broadcast', { event: 'msg_seen' }, ({ payload }) => {
        if (!payload || payload.from === myId) return;
        const tickEl = document.querySelector(`[data-msg-id="${payload.msgId}"] .tick`);
        if (tickEl) {
          tickEl.textContent = '✓✓';
          tickEl.classList.add('seen');
        }
      })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (!payload || payload.from === myId) return;
        showRemoteTyping();
      })
      .on('broadcast', { event: 'msg_edit' }, ({ payload }) => {
        if (!payload || payload.from === myId) return;
        const clean = window.ChatGuard.sanitizeIncoming(payload.text);
        if (!clean) return;
        applyLocalEdit(payload.msgId, clean);
      })
      .on('broadcast', { event: 'msg_unsend' }, ({ payload }) => {
        if (!payload || payload.from === myId) return;
        applyLocalUnsend(payload.msgId);
      })
      .on('broadcast', { event: 'stranger_left' }, ({ payload }) => {
        if (!payload || payload.from === myId) return;
        handleStrangerDisconnected();
      })
      .on('presence', { event: 'leave' }, ({ key }) => {
        if (key !== myId && isMatched) {
          handleStrangerDisconnected();
        }
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await roomChannel.track({ online: true });
        }
      });
  }

  async function handleStrangerDisconnected() {
    if (!isMatched) return;
    await leaveRoom(false);
    wipeChatMemoryAndDOM();
    setStatus('disconnected', 'Disconnected');
    setInputEnabled(false);
    disconnectedBanner.classList.remove('hidden');
    buzz(25);
  }

  // ===== RENDERING (100% XSS-SAFE .textContent) =====
  function renderMessage(msg) {
    const row = document.createElement('div');
    row.className = `msg-row ${msg.sender}`;
    row.dataset.msgId = msg.id;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';

    if (msg.replyTo) {
      const quote = document.createElement('div');
      quote.className = 'reply-quote';
      quote.textContent = msg.replyTo.text;
      bubble.appendChild(quote);
    }

    const textSpan = document.createElement('span');
    textSpan.className = 'msg-text';
    textSpan.textContent = msg.text;
    bubble.appendChild(textSpan);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';

    const editedTag = document.createElement('span');
    editedTag.className = 'edited-tag';
    editedTag.textContent = msg.edited ? 'edited' : '';
    meta.appendChild(editedTag);

    if (msg.sender === 'me') {
      const tick = document.createElement('span');
      tick.className = 'tick';
      tick.textContent = '✓';
      meta.appendChild(tick);
    }

    // Tap bubble to open Reply / Edit / Unsend menu
    bubble.addEventListener('click', () => openMessageMenu(msg.id));

    row.appendChild(bubble);
    row.appendChild(meta);
    chatMessages.appendChild(row);
    scrollToBottom(msg.sender === 'me');
  }

  function applyLocalEdit(msgId, newText) {
    const found = messages.find((m) => m.id === msgId);
    if (found) {
      found.text = newText;
      found.edited = true;
    }
    const row = document.querySelector(`[data-msg-id="${msgId}"]`);
    if (row) {
      const textEl = row.querySelector('.msg-text');
      const editEl = row.querySelector('.edited-tag');
      if (textEl) textEl.textContent = newText;
      if (editEl) editEl.textContent = 'edited';
    }
  }

  function applyLocalUnsend(msgId) {
    messages = messages.filter((m) => m.id !== msgId);
    const row = document.querySelector(`[data-msg-id="${msgId}"]`);
    if (row) row.remove();
  }

  // ===== TYPING INDICATOR =====
  function showRemoteTyping() {
    typingBar.classList.remove('hidden');
    clearTimeout(remoteTypingTimer);
    remoteTypingTimer = setTimeout(hideRemoteTyping, 2600);
  }

  function hideRemoteTyping() {
    typingBar.classList.add('hidden');
    clearTimeout(remoteTypingTimer);
  }

  // ===== SEND / EDIT HANDLER =====
  function handleSend() {
    if (!isMatched || !roomChannel) return;

    const check = window.ChatGuard.validateOutgoing(msgInput.value, Boolean(editTargetId));
    if (!check.ok) {
      if (check.reason) showToast(check.reason);
      return;
    }

    const cleanText = check.text;

    if (editTargetId) {
      applyLocalEdit(editTargetId, cleanText);
      roomChannel.send({
        type: 'broadcast',
        event: 'msg_edit',
        payload: { from: myId, msgId: editTargetId, text: cleanText }
      });
      clearContext();
      msgInput.value = '';
      autoResizeInput();
      buzz(8);
      return;
    }

    const msgObj = {
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sender: 'me',
      text: cleanText,
      replyTo: replyTarget ? { id: replyTarget.id, text: replyTarget.text } : null,
      edited: false
    };

    // Optimistic 0ms render
    messages.push(msgObj);
    renderMessage(msgObj);
    buzz(8);

    roomChannel.send({
      type: 'broadcast',
      event: 'chat_msg',
      payload: {
        from: myId,
        id: msgObj.id,
        text: msgObj.text,
        replyTo: msgObj.replyTo
      }
    });

    clearContext();
    msgInput.value = '';
    autoResizeInput();
  }

  // ===== MESSAGE ACTION MENU (Reply / Edit / Unsend) =====
  function openMessageMenu(msgId) {
    const msg = messages.find((m) => m.id === msgId);
    if (!msg) return;
    activeMenuMsgId = msgId;

    const isMine = msg.sender === 'me';
    menuEdit.classList.toggle('hidden', !isMine);
    menuUnsend.classList.toggle('hidden', !isMine);
    menuBackdrop.classList.remove('hidden');
    buzz(8);
  }

  function closeMessageMenu() {
    activeMenuMsgId = null;
    menuBackdrop.classList.add('hidden');
  }

  menuReply.addEventListener('click', () => {
    const msg = messages.find((m) => m.id === activeMenuMsgId);
    if (msg) {
      clearContext();
      replyTarget = msg;
      contextLabel.textContent = msg.sender === 'me' ? 'Replying to Yourself' : 'Replying to Stranger';
      contextText.textContent = msg.text;
      contextBar.classList.remove('hidden');
      msgInput.focus();
    }
    closeMessageMenu();
  });

  menuEdit.addEventListener('click', () => {
    const msg = messages.find((m) => m.id === activeMenuMsgId);
    if (msg && msg.sender === 'me') {
      clearContext();
      editTargetId = msg.id;
      contextLabel.textContent = 'Editing message';
      contextText.textContent = msg.text;
      contextBar.classList.remove('hidden');
      msgInput.value = msg.text;
      autoResizeInput();
      msgInput.focus();
    }
    closeMessageMenu();
  });

  menuUnsend.addEventListener('click', () => {
    if (activeMenuMsgId && roomChannel) {
      const targetId = activeMenuMsgId;
      applyLocalUnsend(targetId);
      roomChannel.send({
        type: 'broadcast',
        event: 'msg_unsend',
        payload: { from: myId, msgId: targetId }
      });
      buzz(10);
    }
    closeMessageMenu();
  });

  menuCancel.addEventListener('click', closeMessageMenu);
  menuBackdrop.addEventListener('click', (e) => {
    if (e.target === menuBackdrop) closeMessageMenu();
  });

  // ===== UI EVENTS =====
  function autoResizeInput() {
    msgInput.style.height = 'auto';
    msgInput.style.height = `${Math.min(msgInput.scrollHeight, 96)}px`;
  }

  btnStart.addEventListener('click', () => {
    buzz(12);
    startSearching();
  });

  btnSkip.addEventListener('click', () => {
    buzz(14);
    startSearching();
  });

  btnFindNew.addEventListener('click', () => {
    buzz(12);
    startSearching();
  });

  btnDisconnect.addEventListener('click', async () => {
    buzz(14);
    await leaveRoom(true);
    await leaveLobby();
    wipeChatMemoryAndDOM();
    chatView.classList.remove('active');
    homeView.classList.add('active');
  });

  btnSend.addEventListener('click', handleSend);
  btnCancelContext.addEventListener('click', clearContext);

  msgInput.addEventListener('input', () => {
    autoResizeInput();
    if (!isMatched || !roomChannel) return;
    const now = Date.now();
    if (now - lastTypingSent > 1500) {
      lastTypingSent = now;
      roomChannel.send({
        type: 'broadcast',
        event: 'typing',
        payload: { from: myId }
      });
    }
  });

  msgInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  chatMessages.addEventListener('scroll', () => {
    const distanceFromBottom = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight;
    isUserScrolledUp = distanceFromBottom > 60;
    if (!isUserScrolledUp) btnNewMsg.classList.add('hidden');
  });

  btnNewMsg.addEventListener('click', () => scrollToBottom(true));

  // Basic copy/context-menu protection on chat area
  chatMessages.addEventListener('contextmenu', (e) => e.preventDefault());

  // Clean disconnect on tab close
  window.addEventListener('pagehide', () => {
    leaveRoom(true);
    leaveLobby();
  });
})();
