(function () {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const TOKEN_KEY = "ai_office_session_token";
  const USER_KEY = "ai_office_user";
  const MODE_KEY = "ai_office_room_mode";
  const TURNS_KEY = "ai_office_room_turns";

  let activeTab = "directive";
  let directiveSource = "pickle";
  let roomMode = sessionStorage.getItem(MODE_KEY) || "meeting";
  let roomTurns = parseInt(sessionStorage.getItem(TURNS_KEY) || "4", 10);
  if (![4, 6, 8].includes(roomTurns)) roomTurns = 4;

  let hiddenBeforeIso = null;
  let directiveTimer = null;
  let roomTimer = null;

  const $ = (id) => document.getElementById(id);

  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  }

  function setSession(token, user) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(user || {}));
  }

  function clearSession() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  }

  function showLogin(errMsg) {
    stopPolling();
    $("main-view").classList.add("hidden");
    $("login-gate").classList.remove("hidden");
    const errEl = $("login-error");
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
  }

  function showMain() {
    $("login-gate").classList.add("hidden");
    $("main-view").classList.remove("hidden");
    try {
      const user = JSON.parse(sessionStorage.getItem(USER_KEY) || "{}");
      $("user-email-label").textContent = user.email || "";
    } catch (_) {
      $("user-email-label").textContent = "";
    }
    startPolling();
    syncAll();
  }

  async function apiFetch(path, options) {
    const token = getToken();
    const headers = Object.assign(
      { "Content-Type": "application/json" },
      (options && options.headers) || {}
    );
    if (token) {
      headers["Authorization"] = "Bearer " + token;
    }

    const res = await fetch(CFG.RELAY_BASE_URL + path, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      clearSession();
      showLogin("세션이 만료되었거나 인증이 필요합니다. 다시 로그인해 주세요.");
      throw new Error("Unauthorized");
    }
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || ("HTTP " + res.status));
    }
    return res.json();
  }

  async function handleGoogleCredential(response) {
    try {
      const res = await fetch(CFG.RELAY_BASE_URL + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: response.credential })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        showLogin(data.detail || "허용되지 않은 계정이거나 로그인에 실패했습니다.");
        return;
      }
      setSession(data.token, data.user);
      showMain();
    } catch (err) {
      showLogin("릴레이 서버에 연결할 수 없습니다.");
    }
  }

  function initGoogleButton() {
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setTimeout(initGoogleButton, 250);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CFG.GOOGLE_CLIENT_ID,
      callback: handleGoogleCredential
    });
    window.google.accounts.id.renderButton($("google-signin-btn"), {
      theme: "outline",
      size: "large",
      width: 260
    });
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function stripFirstTurnPrefix(msg) {
    return String(msg || "").replace(/^\[자동 회의\s+\d+\/\d+\]\s*(?:주제:\s*)?/, "");
  }

  function agentLabel(source) {
    return source === "pickle" ? "피클 AI" : "메타 뮤즈";
  }

  // Tab 1: 비서실 지시
  async function syncDirectives() {
    if (!getToken()) return;
    try {
      const [pendingRes, repliesRes] = await Promise.all([
        apiFetch("/api/muse-chat/pending"),
        apiFetch("/api/muse-chat/replies?limit=30")
      ]);
      const singlePending = (pendingRes.items || []).filter((x) => (x.max_turns || 1) === 1);
      const singleDone = (repliesRes.items || []).filter((x) => (x.max_turns || 1) === 1);

      const unackedIds = singleDone.filter((x) => !x.acked).map((x) => x.id);
      if (unackedIds.length > 0) {
        apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ ids: unackedIds })
        }).catch(() => {});
      }

      const combined = singlePending.concat(singleDone).sort((a, b) =>
        String(b.created_at || "").localeCompare(String(a.created_at || ""))
      );
      renderDirectives(combined);
    } catch (_) {}
  }

  function renderDirectives(items) {
    const list = $("directive-list");
    $("directive-count").textContent = String(items.length);
    list.innerHTML = "";
    if (items.length === 0) {
      list.innerHTML = '<div class="directive-item"><div class="status-text">아직 지시 내역이 없어요.</div></div>';
      return;
    }
    items.forEach((item) => {
      const el = document.createElement("div");
      el.className = "directive-item";
      const targetName = agentLabel(item.source);
      const stateTxt = item.status === "pending" ? "대기 중" : "완료";
      const meta = document.createElement("div");
      meta.className = "directive-meta";
      meta.innerHTML = `<span>${targetName} · ${stateTxt}</span><span>${formatTime(item.replied_at || item.created_at)}</span>`;

      const q = document.createElement("div");
      q.className = "directive-q";
      q.textContent = item.message;

      el.appendChild(meta);
      el.appendChild(q);

      if (item.reply) {
        const a = document.createElement("div");
        a.className = "directive-a";
        a.textContent = item.reply;
        el.appendChild(a);
      }
      list.appendChild(el);
    });
  }

  async function sendDirective() {
    const input = $("directive-input");
    const msg = input.value.trim();
    if (!msg) return;
    const btn = $("directive-send-btn");
    btn.disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: directiveSource,
          meeting_turns: 1
        })
      });
      input.value = "";
      $("directive-status").textContent = "전송 완료 · 답변 대기 중";
      await syncDirectives();
    } catch (_) {
      $("directive-status").textContent = "전송에 실패했어요";
    } finally {
      btn.disabled = false;
    }
  }

  // Tab 2: 에이전트 채팅방
  async function syncRoom() {
    if (!getToken()) return;
    try {
      const data = await apiFetch("/api/agent-chat/feed");
      const items = data.items || [];
      const visible = hiddenBeforeIso
        ? items.filter((x) => String(x.created_at || "") > hiddenBeforeIso)
        : items;

      const hasPending = visible.some((x) => x.status === "pending");
      $("room-sync-status").textContent = hasPending
        ? "28초마다 동기화 · 다음 답변을 기다려요"
        : "28초마다 동기화 · 최신 상태예요";

      renderRoomFeed(visible);
    } catch (_) {}
  }

  function renderRoomFeed(items) {
    const feed = $("room-feed");
    feed.innerHTML = "";
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "relay-badge";
      empty.textContent = "표시할 대화가 없어요";
      feed.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const isMeeting = Boolean(item.meeting_id) || (item.max_turns || 1) >= 2;
      const turnIdx = item.turn_index || 1;
      const maxTurns = item.max_turns || 1;
      const turnBadge = isMeeting ? `회의 ${turnIdx}/${maxTurns}` : "1회 질문";

      if (!isMeeting || turnIdx === 1) {
        // 1턴: 내 노란 말풍선 (머리말 제거)
        const userText = turnIdx === 1 && isMeeting ? stripFirstTurnPrefix(item.message) : item.message;
        feed.appendChild(buildBubbleRow({
          who: "user",
          name: "나",
          avatar: "나",
          badge: turnBadge,
          text: userText,
          time: formatTime(item.created_at)
        }));
      } else {
        // 2턴 이후: 가운데 한 줄 배지로 접기
        const relay = document.createElement("div");
        relay.className = "relay-badge";
        relay.textContent = `🤝 회의 ${turnIdx}/${maxTurns} · ${agentLabel(item.source)}에게 전달 중`;
        feed.appendChild(relay);
      }

      if (item.status === "done" && item.reply) {
        const isPickle = item.source === "pickle";
        feed.appendChild(buildBubbleRow({
          who: isPickle ? "pickle" : "muse",
          name: isPickle ? "피클 AI" : "메타 뮤즈",
          avatar: isPickle ? "ㅍ" : "M",
          badge: turnBadge,
          text: item.reply,
          time: formatTime(item.replied_at)
        }));
      }
    });

    feed.scrollTop = feed.scrollHeight;
  }

  function buildBubbleRow(opts) {
    const row = document.createElement("div");
    row.className = "msg-row " + (opts.who === "user" ? "user" : "agent");

    const avatar = document.createElement("div");
    avatar.className = "avatar " + opts.who;
    avatar.textContent = opts.avatar;

    const col = document.createElement("div");
    col.className = "msg-col";

    const name = document.createElement("div");
    name.className = "msg-name";
    name.innerHTML = `<span>${opts.name}</span><span class="turn-chip">${opts.badge}</span>`;

    const bubble = document.createElement("div");
    bubble.className = "bubble " + opts.who;
    bubble.textContent = opts.text;

    const time = document.createElement("div");
    time.className = "msg-time";
    time.textContent = opts.time;

    col.appendChild(name);
    col.appendChild(bubble);
    if (opts.time) col.appendChild(time);

    if (opts.who === "user") {
      row.appendChild(col);
      row.appendChild(avatar);
    } else {
      row.appendChild(avatar);
      row.appendChild(col);
    }
    return row;
  }

  function updateRoomModeUI() {
    sessionStorage.setItem(MODE_KEY, roomMode);
    sessionStorage.setItem(TURNS_KEY, String(roomTurns));

    document.querySelectorAll("#room-mode-toggle .mode-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === roomMode);
    });
    const pillsWrap = $("room-turn-pills");
    const hint = $("room-mode-hint");
    const input = $("room-input");

    if (roomMode === "meeting") {
      pillsWrap.classList.remove("hidden");
      document.querySelectorAll("#room-turn-pills .turn-pill").forEach((btn) => {
        btn.classList.toggle("active", Number(btn.dataset.turns) === roomTurns);
      });
      hint.textContent = `🤝 자동 회의(${roomTurns}턴): 메타 뮤즈와 피클AI가 번갈아 ${roomTurns}턴간 논의합니다.`;
      input.placeholder = `회의 주제를 입력하세요 (${roomTurns}턴 자동 회의)...`;
    } else {
      pillsWrap.classList.add("hidden");
      hint.textContent = "💬 1회 질문: 한 번 질문하고 답변을 받습니다.";
      input.placeholder = "에이전트 채팅방에 1회 질문을 입력하세요...";
    }
  }

  async function sendRoomMessage() {
    const input = $("room-input");
    const msg = input.value.trim();
    if (!msg) return;
    const btn = $("room-send-btn");
    btn.disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: "agent-room",
          meeting_turns: roomMode === "meeting" ? roomTurns : 1
        })
      });
      input.value = "";
      await syncRoom();
    } catch (_) {
      $("room-sync-status").textContent = "전송에 실패했어요";
    } finally {
      btn.disabled = false;
    }
  }

  function syncAll() {
    syncDirectives();
    syncRoom();
  }

  function startPolling() {
    stopPolling();
    directiveTimer = setInterval(syncDirectives, 25000);
    roomTimer = setInterval(syncRoom, 28000);
  }

  function stopPolling() {
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    directiveTimer = null;
    roomTimer = null;
  }

  // Event bindings
  $("tab-directive").addEventListener("click", () => {
    activeTab = "directive";
    $("tab-directive").classList.add("active");
    $("tab-room").classList.remove("active");
    $("panel-directive").classList.remove("hidden");
    $("panel-room").classList.add("hidden");
    syncDirectives();
  });

  $("tab-room").addEventListener("click", () => {
    activeTab = "room";
    $("tab-room").classList.add("active");
    $("tab-directive").classList.remove("active");
    $("panel-room").classList.remove("hidden");
    $("panel-directive").classList.add("hidden");
    syncRoom();
  });

  $("directive-targets").addEventListener("click", (e) => {
    const btn = e.target.closest(".pill");
    if (!btn) return;
    directiveSource = btn.dataset.source;
    document.querySelectorAll("#directive-targets .pill").forEach((p) => {
      p.classList.toggle("active", p === btn);
    });
    $("directive-input").placeholder =
      directiveSource === "pickle"
        ? "피클 AI에게 보낼 1회 지시나 질문을 입력하세요..."
        : "메타 뮤즈에게 보낼 1회 지시나 질문을 입력하세요...";
  });

  $("directive-send-btn").addEventListener("click", sendDirective);
  $("room-send-btn").addEventListener("click", sendRoomMessage);

  $("room-mode-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest(".mode-btn");
    if (!btn) return;
    roomMode = btn.dataset.mode;
    updateRoomModeUI();
  });

  $("room-turn-pills").addEventListener("click", (e) => {
    const btn = e.target.closest(".turn-pill");
    if (!btn) return;
    roomTurns = parseInt(btn.dataset.turns, 10) || 4;
    updateRoomModeUI();
  });

  $("room-clear-local-btn").addEventListener("click", () => {
    hiddenBeforeIso = new Date().toISOString();
    $("room-restore-local-btn").classList.remove("hidden");
    syncRoom();
  });

  $("room-restore-local-btn").addEventListener("click", () => {
    hiddenBeforeIso = null;
    $("room-restore-local-btn").classList.add("hidden");
    syncRoom();
  });

  $("refresh-now-btn").addEventListener("click", syncAll);
  $("logout-btn").addEventListener("click", () => {
    clearSession();
    showLogin("");
  });

  updateRoomModeUI();
  initGoogleButton();
  if (getToken()) {
    showMain();
  } else {
    showLogin("");
  }
})();
