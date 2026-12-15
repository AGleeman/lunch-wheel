(function (global) {
  'use strict';

  const TWO_PI = Math.PI * 2;
  const POINTER_ANGLE = Math.PI * 1.5; // 12点钟方向
  const STORAGE_KEY = 'lunch_wheel_state_v1';
  const MAX_ITEMS = 36;
  const MIN_ACTIVE_ITEMS = 2;

  const PALETTE = [
    '#FF6B35',
    '#FFB703',
    '#2EC4B6',
    '#E63946',
    '#457B9D',
    '#8AC926',
    '#FB8500',
    '#9B5DE5',
    '#F15BB5',
    '#00BBF9',
    '#F4A261',
    '#2A9D8F',
  ];

  const TEMPLATES = {
    daily: [
      '黄焖鸡米饭',
      '隆江猪脚饭',
      '麻辣烫',
      '牛肉面',
      '沙县小吃',
      '煲仔饭',
      '酸菜鱼饭',
      '烤肉拌饭',
    ],
    light: [
      '鸡胸肉能量碗',
      '烟熏三文鱼沙拉',
      '荞麦冷面',
      '牛肉藜麦饭',
      '越南鸡肉粉',
      'Subway 全麦三明治',
    ],
    heavy: [
      '川味冒菜',
      '麻辣香锅',
      '螺蛳粉',
      '韩式炸鸡',
      '小龙虾盖饭',
      '重庆小面',
      '铁板烧肉饭',
      '酸辣粉',
    ],
    tea: [
      '冰美式 + 贝果',
      '杨枝甘露',
      '珍珠奶茶',
      '抹茶拿铁',
      '肉桂卷',
      '生椰拿铁',
      '芋泥波波',
      '水果捞',
    ],
  };

  const WIN_COMMENTS = [
    '香气已经飘过来了，今天就是它！',
    '别犹豫了，早点下单早点干饭！',
    '命中注定的一顿，吃饱才有力气干活！',
    '转盘亲自认证的今日最佳选择！',
    '这把稳了，直接冲！',
  ];

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  /**
   * 根据转盘当前旋转角（弧度）与启用扇区数，计算12点钟指针命中的扇区索引
   */
  function getWinnerIndex(rotationRad, count) {
    if (!Number.isFinite(rotationRad) || !Number.isInteger(count) || count <= 0) {
      return 0;
    }
    const sliceArc = TWO_PI / count;
    const localAngle = (((POINTER_ANGLE - rotationRad) % TWO_PI) + TWO_PI) % TWO_PI;
    return Math.floor(localAngle / sliceArc) % count;
  }

  /**
   * 根据力度百分比（10~100）计算物理初速度与阻尼参数
   */
  function computeSpinPhysics(forcePercent, randFn) {
    const rand = typeof randFn === 'function' ? randFn : Math.random;
    const force = clamp(Number(forcePercent) || 55, 10, 100);
    const t = (force - 10) / 90;
    const baseV0 = 9.5 + t * 38.5;
    const v0 = baseV0 + rand() * 4.5;
    const drag = 0.55;
    const coulomb = 0.85 * (0.94 + rand() * 0.12);

    const estimatedSeconds = (1 / drag) * Math.log(1 + (drag * v0) / coulomb);
    const totalRadians = v0 / drag - (coulomb / drag) * estimatedSeconds;
    const estimatedTurns = totalRadians / TWO_PI;

    return {
      force,
      v0,
      drag,
      coulomb,
      estimatedTurns,
      estimatedSeconds,
    };
  }

  /**
   * 单步物理积分：指数阻尼 + 库仑摩擦
   */
  function stepPhysics(state, rawDt) {
    const dt = clamp(Number(rawDt) || 0, 0, 0.05);
    if (dt === 0 || state.omega <= 0.02) {
      return {
        angle: state.angle,
        omega: 0,
        drag: state.drag,
        coulomb: state.coulomb,
        stopped: true,
      };
    }

    const nextOmegaRaw = state.omega * Math.exp(-state.drag * dt) - state.coulomb * dt;
    const stopped = nextOmegaRaw <= 0.02;
    const nextOmega = stopped ? 0 : nextOmegaRaw;
    const nextAngle = state.angle + 0.5 * (state.omega + nextOmega) * dt;

    return {
      angle: nextAngle,
      omega: nextOmega,
      drag: state.drag,
      coulomb: state.coulomb,
      stopped,
    };
  }

  function bytesToBase64Url(bytes) {
    let base64 = '';
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      base64 = Buffer.from(bytes).toString('base64');
    } else {
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      base64 = btoa(binary);
    }
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function base64UrlToBytes(str) {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return new Uint8Array(Buffer.from(padded, 'base64'));
    }
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function encodeSharePayload(data) {
    const title = typeof data.title === 'string' && data.title.trim()
      ? data.title.trim().slice(0, 24)
      : '中午吃什么？';
    const rawItems = Array.isArray(data.items) ? data.items : [];
    const compactItems = rawItems
      .filter((it) => it && typeof it.name === 'string' && it.name.trim())
      .slice(0, MAX_ITEMS)
      .map((it) => [it.name.trim().slice(0, 24), it.enabled === false ? 0 : 1]);

    const json = JSON.stringify({ t: title, i: compactItems });
    const bytes = new TextEncoder().encode(json);
    return bytesToBase64Url(bytes);
  }

  function decodeSharePayload(encoded) {
    if (typeof encoded !== 'string' || !encoded || encoded.length > 4096) {
      return null;
    }
    if (!/^[A-Za-z0-9\-_]+$/.test(encoded)) {
      return null;
    }
    try {
      const bytes = base64UrlToBytes(encoded);
      const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const parsed = JSON.parse(json);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.i)) {
        return null;
      }

      const items = parsed.i
        .map((entry) => {
          if (Array.isArray(entry) && typeof entry[0] === 'string') {
            const name = entry[0].trim().slice(0, 24);
            if (!name) return null;
            return { name, enabled: entry[1] !== 0 };
          }
          if (entry && typeof entry.name === 'string') {
            const name = entry.name.trim().slice(0, 24);
            if (!name) return null;
            return { name, enabled: entry.enabled !== false };
          }
          return null;
        })
        .filter(Boolean)
        .slice(0, MAX_ITEMS);

      if (items.length === 0) {
        return null;
      }

      const title = typeof parsed.t === 'string' && parsed.t.trim()
        ? parsed.t.trim().slice(0, 24)
        : '中午吃什么？';

      return { title, items };
    } catch (_err) {
      return null;
    }
  }

  function getSliceColor(index, total) {
    let idx = index % PALETTE.length;
    if (total > PALETTE.length && index === total - 1 && idx === 0) {
      idx = 2;
    }
    return PALETTE[idx];
  }

  function getContrastTextColor(hex) {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.64 ? '#2B2118' : '#FFFFFF';
  }

  function selectRecorderMimeType(isSupportedFn) {
    const check = typeof isSupportedFn === 'function'
      ? isSupportedFn
      : (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
        ? (type) => MediaRecorder.isTypeSupported(type)
        : () => false);
    const candidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      const mimeType = candidates[i];
      if (check(mimeType)) {
        return {
          mimeType,
          ext: mimeType.startsWith('video/mp4') ? 'mp4' : 'webm',
        };
      }
    }
    return { mimeType: '', ext: 'webm' };
  }

  function formatRecordDuration(ms) {
    const safeMs = Math.max(0, Number(ms) || 0);
    const totalSec = Math.floor(safeMs / 1000);
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function buildRecordFilename(title, date, ext) {
    const raw = typeof title === 'string' ? title.trim() : '';
    const cleaned = raw.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '');
    const safeTitle = cleaned || 'lunch_wheel';
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const safeExt = ext === 'mp4' ? 'mp4' : 'webm';
    return `${safeTitle}_${yyyy}${mm}${dd}_${hh}${mi}${ss}.${safeExt}`;
  }

  // Browser runtime
  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    const dom = {
      wheelTitleInput: document.getElementById('wheelTitleInput'),
      soundToggle: document.getElementById('soundToggle'),
      soundIcon: document.getElementById('soundIcon'),
      soundLabel: document.getElementById('soundLabel'),
      recordModeSelect: document.getElementById('recordModeSelect'),
      recordToggleBtn: document.getElementById('recordToggleBtn'),
      recordDot: document.getElementById('recordDot'),
      recordBtnLabel: document.getElementById('recordBtnLabel'),
      recordStatusBar: document.getElementById('recordStatusBar'),
      recordModeHint: document.getElementById('recordModeHint'),
      recordTimer: document.getElementById('recordTimer'),
      stopRecordBarBtn: document.getElementById('stopRecordBarBtn'),
      shareBtn: document.getElementById('shareBtn'),
      sharedBanner: document.getElementById('sharedBanner'),
      dismissSharedBanner: document.getElementById('dismissSharedBanner'),
      wheelPointer: document.getElementById('wheelPointer'),
      wheelCanvas: document.getElementById('wheelCanvas'),
      confettiCanvas: document.getElementById('confettiCanvas'),
      centerSpinBtn: document.getElementById('centerSpinBtn'),
      forceValue: document.getElementById('forceValue'),
      forceHint: document.getElementById('forceHint'),
      forceMeterFill: document.getElementById('forceMeterFill'),
      forceSlider: document.getElementById('forceSlider'),
      spinBtn: document.getElementById('spinBtn'),
      spinBtnText: document.getElementById('spinBtnText'),
      activeCountHint: document.getElementById('activeCountHint'),
      addItemForm: document.getElementById('addItemForm'),
      itemInput: document.getElementById('itemInput'),
      addItemBtn: document.getElementById('addItemBtn'),
      toggleBatchBtn: document.getElementById('toggleBatchBtn'),
      shuffleBtn: document.getElementById('shuffleBtn'),
      enableAllBtn: document.getElementById('enableAllBtn'),
      resetDefaultBtn: document.getElementById('resetDefaultBtn'),
      batchEditor: document.getElementById('batchEditor'),
      batchTextarea: document.getElementById('batchTextarea'),
      cancelBatchBtn: document.getElementById('cancelBatchBtn'),
      applyBatchBtn: document.getElementById('applyBatchBtn'),
      itemList: document.getElementById('itemList'),
      clearHistoryBtn: document.getElementById('clearHistoryBtn'),
      historyList: document.getElementById('historyList'),
      resultModal: document.getElementById('resultModal'),
      resultTitle: document.getElementById('resultTitle'),
      resultSub: document.getElementById('resultSub'),
      resultComment: document.getElementById('resultComment'),
      acceptResultBtn: document.getElementById('acceptResultBtn'),
      excludeAndSpinBtn: document.getElementById('excludeAndSpinBtn'),
      spinAgainBtn: document.getElementById('spinAgainBtn'),
      stopRecordFromModalBtn: document.getElementById('stopRecordFromModalBtn'),
      recordModal: document.getElementById('recordModal'),
      recordMeta: document.getElementById('recordMeta'),
      recordPreviewVideo: document.getElementById('recordPreviewVideo'),
      downloadVideoBtn: document.getElementById('downloadVideoBtn'),
      reRecordBtn: document.getElementById('reRecordBtn'),
      closeRecordModalBtn: document.getElementById('closeRecordModalBtn'),
      toast: document.getElementById('toast'),
    };

    const wheelCtx = dom.wheelCanvas.getContext('2d');
    const confettiCtx = dom.confettiCanvas.getContext('2d');

    const defaultItems = () => TEMPLATES.daily.map((name) => ({ name, enabled: true }));

    const appState = {
      title: '中午吃什么？',
      items: defaultItems(),
      force: 55,
      soundEnabled: true,
      history: [],
      wheelAngle: -Math.PI / 2,
      spinning: false,
      charging: false,
      chargeStartTime: 0,
      chargeDirection: 1,
      chargeFrameId: null,
      spinFrameId: null,
      physics: null,
      lastTickIndex: -1,
      lastTickSoundAt: 0,
      lastWinner: null,
      spinMeta: null,
      confettiParticles: [],
      confettiFrameId: null,
      audioCtx: null,
      audioDest: null,
      keepAliveOsc: null,
      keepAliveGain: null,
      pointerAngleDeg: 0,
      recording: false,
      recordMode: 'wheel',
      mediaRecorder: null,
      recordChunks: [],
      recordStream: null,
      recordCanvas: null,
      recordCtx: null,
      recordFrameId: null,
      recordTimerId: null,
      recordStartAt: 0,
      recordedUrl: '',
      recordedFilename: '',
      recordedMimeType: '',
      recordedExt: 'webm',
      recordedBlobSize: 0,
      toastTimer: null,
      pointerTickTimer: null,
      spaceHeld: false,
    };

    function getActiveItems() {
      return appState.items.filter((item) => item.enabled);
    }

    function showToast(msg) {
      dom.toast.textContent = msg;
      dom.toast.classList.remove('hidden');
      clearTimeout(appState.toastTimer);
      appState.toastTimer = setTimeout(() => {
        dom.toast.classList.add('hidden');
      }, 2400);
    }

    function saveState() {
      try {
        const payload = {
          title: appState.title,
          items: appState.items,
          force: appState.force,
          soundEnabled: appState.soundEnabled,
          history: appState.history.slice(0, 10),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch (_err) {
        // Ignore storage quota / private mode errors
      }
    }

    function loadInitialState() {
      let loadedFromShare = false;
      try {
        const savedRaw = localStorage.getItem(STORAGE_KEY);
        if (savedRaw) {
          const saved = JSON.parse(savedRaw);
          if (saved && typeof saved === 'object') {
            if (typeof saved.title === 'string' && saved.title.trim()) {
              appState.title = saved.title.trim().slice(0, 24);
            }
            if (Array.isArray(saved.items) && saved.items.length > 0) {
              const valid = saved.items
                .filter((it) => it && typeof it.name === 'string' && it.name.trim())
                .slice(0, MAX_ITEMS)
                .map((it) => ({
                  name: it.name.trim().slice(0, 24),
                  enabled: it.enabled !== false,
                }));
              if (valid.length > 0) {
                appState.items = valid;
              }
            }
            if (Number.isFinite(saved.force)) {
              appState.force = Math.round(clamp(saved.force, 10, 100));
            }
            if (typeof saved.soundEnabled === 'boolean') {
              appState.soundEnabled = saved.soundEnabled;
            }
            if (Array.isArray(saved.history)) {
              appState.history = saved.history.slice(0, 10);
            }
          }
        }
      } catch (_err) {
        // Ignore invalid localStorage data
      }

      const params = new URLSearchParams(window.location.search);
      let sharedToken = params.get('m');
      if (!sharedToken && window.location.hash.startsWith('#m=')) {
        sharedToken = window.location.hash.slice(3);
      }
      if (sharedToken) {
        const decoded = decodeSharePayload(sharedToken);
        if (decoded) {
          appState.title = decoded.title;
          appState.items = decoded.items;
          loadedFromShare = true;
          saveState();
        }
      }

      if (loadedFromShare) {
        dom.sharedBanner.classList.remove('hidden');
      }
    }

    function ensureAudioContext() {
      if (!appState.soundEnabled) return null;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!appState.audioCtx) {
        appState.audioCtx = new Ctx();
        if (typeof appState.audioCtx.createMediaStreamDestination === 'function') {
          appState.audioDest = appState.audioCtx.createMediaStreamDestination();
        }
      }
      if (appState.audioCtx.state === 'suspended') {
        appState.audioCtx.resume().catch(() => {});
      }
      return appState.audioCtx;
    }

    function playTickSound() {
      if (!appState.soundEnabled) return;
      const nowMs = performance.now();
      if (nowMs - appState.lastTickSoundAt < 28) return;
      appState.lastTickSoundAt = nowMs;

      const ctx = ensureAudioContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(900, now);
      osc.frequency.exponentialRampToValueAtTime(280, now + 0.025);

      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);

      osc.connect(gain);
      gain.connect(ctx.destination);
      if (appState.audioDest) {
        gain.connect(appState.audioDest);
      }
      osc.start(now);
      osc.stop(now + 0.03);
    }

    function playWinSound() {
      if (!appState.soundEnabled) return;
      const ctx = ensureAudioContext();
      if (!ctx) return;

      const notes = [523.25, 659.25, 783.99, 1046.5];
      const baseTime = ctx.currentTime;
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = baseTime + idx * 0.08;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.16, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);

        osc.connect(gain);
        gain.connect(ctx.destination);
        if (appState.audioDest) {
          gain.connect(appState.audioDest);
        }
        osc.start(start);
        osc.stop(start + 0.38);
      });
    }

    function triggerPointerTick() {
      appState.pointerAngleDeg = -18;
      dom.wheelPointer.classList.remove('pointer-tick');
      // Force reflow for repeatable tick animation
      void dom.wheelPointer.offsetWidth;
      dom.wheelPointer.classList.add('pointer-tick');
      clearTimeout(appState.pointerTickTimer);
      appState.pointerTickTimer = setTimeout(() => {
        dom.wheelPointer.classList.remove('pointer-tick');
      }, 120);
    }

    function resizeCanvases() {
      const wrap = dom.wheelCanvas.parentElement;
      const size = wrap.clientWidth || 380;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

      dom.wheelCanvas.width = Math.round(size * dpr);
      dom.wheelCanvas.height = Math.round(size * dpr);
      wheelCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const confettiSize = size + 24;
      dom.confettiCanvas.width = Math.round(confettiSize * dpr);
      dom.confettiCanvas.height = Math.round(confettiSize * dpr);
      confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      drawWheel();
    }

    function drawWheel() {
      const wrap = dom.wheelCanvas.parentElement;
      const size = wrap.clientWidth || 380;
      const cx = size / 2;
      const cy = size / 2;
      const outerR = size * 0.48;
      const rimWidth = Math.max(12, size * 0.042);
      const wheelR = outerR - rimWidth;

      wheelCtx.clearRect(0, 0, size, size);

      // Outer rim
      const rimGrad = wheelCtx.createRadialGradient(cx, cy, wheelR, cx, cy, outerR);
      rimGrad.addColorStop(0, '#593A22');
      rimGrad.addColorStop(0.6, '#3B2818');
      rimGrad.addColorStop(1, '#26180E');
      wheelCtx.beginPath();
      wheelCtx.arc(cx, cy, outerR, 0, TWO_PI);
      wheelCtx.fillStyle = rimGrad;
      wheelCtx.fill();

      const active = getActiveItems();
      const total = active.length;

      if (total === 0) {
        wheelCtx.beginPath();
        wheelCtx.arc(cx, cy, wheelR, 0, TWO_PI);
        wheelCtx.fillStyle = '#FFE7CC';
        wheelCtx.fill();
        wheelCtx.fillStyle = '#7C6654';
        wheelCtx.font = 'bold 16px sans-serif';
        wheelCtx.textAlign = 'center';
        wheelCtx.textBaseline = 'middle';
        wheelCtx.fillText('请至少启用 2 个菜品', cx, cy);
        return;
      }

      const sliceArc = TWO_PI / total;
      const fontSize = clamp(Math.round(size * (total > 14 ? 0.032 : total > 8 ? 0.038 : 0.044)), 11, 18);

      for (let i = 0; i < total; i += 1) {
        const startAngle = appState.wheelAngle + i * sliceArc;
        const endAngle = startAngle + sliceArc;
        const color = getSliceColor(i, total);

        wheelCtx.beginPath();
        wheelCtx.moveTo(cx, cy);
        wheelCtx.arc(cx, cy, wheelR, startAngle, endAngle);
        wheelCtx.closePath();
        wheelCtx.fillStyle = color;
        wheelCtx.fill();

        wheelCtx.lineWidth = 2;
        wheelCtx.strokeStyle = 'rgba(255, 249, 242, 0.75)';
        wheelCtx.stroke();

        // Text label
        const midAngle = startAngle + sliceArc / 2;
        wheelCtx.save();
        wheelCtx.translate(cx, cy);
        wheelCtx.rotate(midAngle);
        wheelCtx.fillStyle = getContrastTextColor(color);
        wheelCtx.font = `700 ${fontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`;
        wheelCtx.textAlign = 'right';
        wheelCtx.textBaseline = 'middle';

        let label = active[i].name;
        const maxLabelWidth = wheelR * 0.62;
        while (label.length > 2 && wheelCtx.measureText(label).width > maxLabelWidth) {
          label = label.slice(0, -1);
        }
        if (label !== active[i].name && label.length >= 2) {
          label = label.slice(0, -1) + '…';
        }
        wheelCtx.fillText(label, wheelR - 14, 0);
        wheelCtx.restore();
      }

      // Rim lights & separator pegs
      const pegRadius = Math.max(3, size * 0.009);
      const lightPhase = appState.spinning ? Math.floor(performance.now() / 150) % 2 : 0;
      for (let i = 0; i < total; i += 1) {
        const boundaryAngle = appState.wheelAngle + i * sliceArc;
        const px = cx + Math.cos(boundaryAngle) * (wheelR + rimWidth * 0.5);
        const py = cy + Math.sin(boundaryAngle) * (wheelR + rimWidth * 0.5);

        wheelCtx.beginPath();
        wheelCtx.arc(px, py, pegRadius, 0, TWO_PI);
        wheelCtx.fillStyle = (i + lightPhase) % 2 === 0 ? '#FFE58F' : '#FFB703';
        wheelCtx.fill();
        wheelCtx.strokeStyle = 'rgba(43, 33, 24, 0.45)';
        wheelCtx.lineWidth = 1;
        wheelCtx.stroke();
      }

      // Subtle inner sheen
      wheelCtx.beginPath();
      wheelCtx.arc(cx, cy, wheelR, 0, TWO_PI);
      wheelCtx.lineWidth = 2.5;
      wheelCtx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
      wheelCtx.stroke();
    }

    function updateForceUI() {
      const f = Math.round(appState.force);
      dom.forceValue.textContent = `${f}%`;
      dom.forceSlider.value = String(f);
      dom.forceMeterFill.style.width = `${f}%`;

      const preview = computeSpinPhysics(f, () => 0.5);
      dom.forceHint.textContent = `预计约 ${preview.estimatedTurns.toFixed(1)} 圈 · ${preview.estimatedSeconds.toFixed(1)} 秒`;

      document.querySelectorAll('.preset-btn').forEach((btn) => {
        const target = Number(btn.dataset.force);
        btn.classList.toggle('active', target === f);
      });
    }

    function updateSoundUI() {
      dom.soundToggle.setAttribute('aria-pressed', String(appState.soundEnabled));
      dom.soundIcon.textContent = appState.soundEnabled ? '🔊' : '🔇';
      dom.soundLabel.textContent = appState.soundEnabled ? '音效开' : '已静音';
    }

    function renderItems() {
      dom.itemList.innerHTML = '';
      const activeList = getActiveItems();

      appState.items.forEach((item, idx) => {
        const li = document.createElement('li');
        li.className = `item-row${item.enabled ? '' : ' is-disabled'}`;

        const dot = document.createElement('span');
        dot.className = 'item-dot';
        const activeIdx = activeList.indexOf(item);
        dot.style.backgroundColor = item.enabled && activeIdx >= 0
          ? getSliceColor(activeIdx, activeList.length)
          : '#D9CFC6';

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'item-name-input';
        nameInput.value = item.name;
        nameInput.maxLength = 24;
        nameInput.setAttribute('aria-label', `菜品名称 ${item.name}`);
        nameInput.addEventListener('change', () => {
          const trimmed = nameInput.value.trim().slice(0, 24);
          if (!trimmed) {
            nameInput.value = item.name;
            showToast('菜名不能为空');
            return;
          }
          appState.items[idx].name = trimmed;
          saveState();
          drawWheel();
        });

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = `item-toggle-btn${item.enabled ? ' active' : ''}`;
        toggleBtn.textContent = item.enabled ? '启用中' : '已排除';
        toggleBtn.addEventListener('click', () => {
          appState.items[idx].enabled = !appState.items[idx].enabled;
          saveState();
          renderItems();
          drawWheel();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'item-delete-btn';
        delBtn.title = '删除该项';
        delBtn.textContent = '×';
        delBtn.addEventListener('click', () => {
          if (appState.items.length <= 2) {
            showToast('至少保留 2 个菜品选项');
            return;
          }
          appState.items.splice(idx, 1);
          saveState();
          renderItems();
          drawWheel();
        });

        li.appendChild(dot);
        li.appendChild(nameInput);
        li.appendChild(toggleBtn);
        li.appendChild(delBtn);
        dom.itemList.appendChild(li);
      });

      const activeCount = activeList.length;
      dom.activeCountHint.textContent = `共 ${appState.items.length} 项 · ${activeCount} 项参与抽签`;
      updateSpinButtonState();
    }

    function renderHistory() {
      dom.historyList.innerHTML = '';
      if (appState.history.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'history-empty';
        empty.textContent = '还没有抽签记录，快转一盘试试！';
        dom.historyList.appendChild(empty);
        return;
      }

      appState.history.forEach((entry) => {
        const li = document.createElement('li');
        li.className = 'history-item';

        const name = document.createElement('strong');
        name.textContent = entry.name;

        const meta = document.createElement('span');
        meta.className = 'history-meta';
        meta.textContent = `${entry.time} · 力度 ${entry.force}%`;

        li.appendChild(name);
        li.appendChild(meta);
        dom.historyList.appendChild(li);
      });
    }

    function updateSpinButtonState() {
      const canSpin = getActiveItems().length >= MIN_ACTIVE_ITEMS && !appState.spinning;
      dom.spinBtn.disabled = !canSpin;
      dom.centerSpinBtn.disabled = !canSpin;
      if (appState.spinning) {
        dom.spinBtnText.textContent = '幸运转盘飞驰中...';
      } else if (getActiveItems().length < MIN_ACTIVE_ITEMS) {
        dom.spinBtnText.textContent = '请至少启用 2 个菜品';
      } else {
        dom.spinBtnText.textContent = '点击开转 · 长按蓄力';
      }
    }

    function launchConfetti() {
      const size = (dom.wheelCanvas.parentElement.clientWidth || 380) + 24;
      const cx = size / 2;
      const cy = size / 2;
      const particles = [];

      for (let i = 0; i < 70; i += 1) {
        const angle = Math.random() * TWO_PI;
        const speed = 120 + Math.random() * 240;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 90,
          w: 6 + Math.random() * 6,
          h: 4 + Math.random() * 5,
          rot: Math.random() * TWO_PI,
          vrot: (Math.random() - 0.5) * 10,
          color: PALETTE[i % PALETTE.length],
          life: 0,
          maxLife: 1.7 + Math.random() * 0.6,
        });
      }

      appState.confettiParticles = particles;
      cancelAnimationFrame(appState.confettiFrameId);
      let lastTime = performance.now();

      function tickConfetti(now) {
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        confettiCtx.clearRect(0, 0, size, size);

        let alive = 0;
        for (let i = 0; i < appState.confettiParticles.length; i += 1) {
          const p = appState.confettiParticles[i];
          p.life += dt;
          if (p.life >= p.maxLife) continue;
          alive += 1;

          p.vy += 420 * dt;
          p.vx *= Math.exp(-1.2 * dt);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.vrot * dt;

          const alpha = Math.max(0, 1 - p.life / p.maxLife);
          confettiCtx.save();
          confettiCtx.globalAlpha = alpha;
          confettiCtx.translate(p.x, p.y);
          confettiCtx.rotate(p.rot);
          confettiCtx.fillStyle = p.color;
          confettiCtx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          confettiCtx.restore();
        }

        if (alive > 0) {
          appState.confettiFrameId = requestAnimationFrame(tickConfetti);
        } else {
          confettiCtx.clearRect(0, 0, size, size);
        }
      }

      appState.confettiFrameId = requestAnimationFrame(tickConfetti);
    }

    function openResultModal(winnerName) {
      appState.lastWinner = winnerName;
      dom.resultTitle.textContent = winnerName;
      const meta = appState.spinMeta || { force: appState.force, turns: 0 };
      dom.resultSub.textContent = `本次力度 ${meta.force}% · 实际旋转 ${meta.turns.toFixed(1)} 圈`;
      dom.resultComment.textContent = WIN_COMMENTS[Math.floor(Math.random() * WIN_COMMENTS.length)];

      const remainingIfExcluded = getActiveItems().filter((it) => it.name !== winnerName).length;
      dom.excludeAndSpinBtn.disabled = remainingIfExcluded < MIN_ACTIVE_ITEMS;
      dom.excludeAndSpinBtn.textContent = remainingIfExcluded < MIN_ACTIVE_ITEMS
        ? '剩余启用品不足 2 项，无法继续排除'
        : '不想吃，排除后再转';
      dom.stopRecordFromModalBtn.classList.toggle('hidden', !appState.recording);

      dom.resultModal.classList.remove('hidden');
    }

    function closeResultModal() {
      dom.resultModal.classList.add('hidden');
    }

    function fillRoundedRect(ctx, x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
      ctx.fill();
    }

    function updateRecordUI() {
      dom.recordToggleBtn.classList.toggle('is-recording', appState.recording);
      dom.recordBtnLabel.textContent = appState.recording ? '停止录屏' : '开始录屏';
      dom.recordModeSelect.disabled = appState.recording;
      dom.recordStatusBar.classList.toggle('hidden', !appState.recording);
      dom.stopRecordFromModalBtn.classList.toggle('hidden', !appState.recording);
      if (appState.recording) {
        dom.recordModeHint.textContent = appState.recordMode === 'screen'
          ? '正在录制：整页录屏'
          : '正在录制：转盘短视频';
        dom.recordTimer.textContent = formatRecordDuration(Date.now() - appState.recordStartAt);
      }
    }

    function startAudioKeepAlive() {
      if (!appState.soundEnabled) return;
      const ctx = ensureAudioContext();
      if (!ctx || !appState.audioDest || appState.keepAliveOsc) return;
      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(220, ctx.currentTime);
        gain.gain.setValueAtTime(0.00001, ctx.currentTime);
        osc.connect(gain);
        gain.connect(appState.audioDest);
        osc.start();
        appState.keepAliveOsc = osc;
        appState.keepAliveGain = gain;
      } catch (_err) {
        // Ignore audio keep-alive failures
      }
    }

    function stopAudioKeepAlive() {
      if (appState.keepAliveOsc) {
        try {
          appState.keepAliveOsc.stop();
          appState.keepAliveOsc.disconnect();
        } catch (_err) {
          // Ignore stop errors
        }
        appState.keepAliveOsc = null;
      }
      if (appState.keepAliveGain) {
        try {
          appState.keepAliveGain.disconnect();
        } catch (_err) {
          // Ignore disconnect errors
        }
        appState.keepAliveGain = null;
      }
    }

    function renderRecordFrame() {
      const canvas = appState.recordCanvas;
      const ctx = appState.recordCtx;
      if (!canvas || !ctx) return;

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Background
      const bgGrad = ctx.createLinearGradient(0, 0, w, h);
      bgGrad.addColorStop(0, '#FFF1DF');
      bgGrad.addColorStop(0.55, '#FFF9F2');
      bgGrad.addColorStop(1, '#FFFDF9');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Header title
      ctx.fillStyle = '#2B2118';
      ctx.font = '800 36px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      let titleText = appState.title || '中午吃什么？';
      if (ctx.measureText(titleText).width > w - 80) {
        while (titleText.length > 2 && ctx.measureText(titleText + '…').width > w - 80) {
          titleText = titleText.slice(0, -1);
        }
        titleText += '…';
      }
      ctx.fillText(`🍽️ ${titleText}`, w / 2, 62);

      // Wheel + Confetti
      const wheelSize = 540;
      const wheelX = (w - wheelSize) / 2;
      const wheelY = 122;
      if (dom.wheelCanvas.width > 0 && dom.wheelCanvas.height > 0) {
        ctx.drawImage(dom.wheelCanvas, wheelX, wheelY, wheelSize, wheelSize);
      }

      // Center spin cap
      const cx = w / 2;
      const cy = wheelY + wheelSize / 2;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, 48, 0, TWO_PI);
      const capGrad = ctx.createRadialGradient(cx - 10, cy - 12, 6, cx, cy, 48);
      capGrad.addColorStop(0, '#FF8B4D');
      capGrad.addColorStop(1, '#E63946');
      ctx.fillStyle = capGrad;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#FFF9F2';
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '900 20px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText('开转', cx, cy - 6);
      ctx.font = '600 11px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText('幸运大转盘', cx, cy + 16);
      ctx.restore();

      // Confetti overlay
      if (dom.confettiCanvas.width > 0 && dom.confettiCanvas.height > 0) {
        const pad = 16;
        ctx.drawImage(dom.confettiCanvas, wheelX - pad, wheelY - pad, wheelSize + pad * 2, wheelSize + pad * 2);
      }

      // 12 o'clock pointer with tick damping
      appState.pointerAngleDeg *= 0.78;
      if (Math.abs(appState.pointerAngleDeg) < 0.3) {
        appState.pointerAngleDeg = 0;
      }
      ctx.save();
      ctx.translate(cx, wheelY + 4);
      ctx.rotate((appState.pointerAngleDeg * Math.PI) / 180);
      ctx.beginPath();
      ctx.moveTo(0, 36);
      ctx.lineTo(-18, -8);
      ctx.arc(0, -8, 18, Math.PI, 0, false);
      ctx.closePath();
      ctx.fillStyle = '#E63946';
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#FFF9F2';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -8, 6, 0, TWO_PI);
      ctx.fillStyle = '#FFF9F2';
      ctx.fill();
      ctx.restore();

      // Bottom status card
      const cardX = 56;
      const cardY = 696;
      const cardW = w - 112;
      const cardH = 120;

      ctx.save();
      ctx.shadowColor = 'rgba(96, 54, 19, 0.12)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = '#FFFFFF';
      fillRoundedRect(ctx, cardX, cardY, cardW, cardH, 22);
      ctx.restore();

      ctx.strokeStyle = '#F2DEC9';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cardX + 22, cardY);
      ctx.arcTo(cardX + cardW, cardY, cardX + cardW, cardY + cardH, 22);
      ctx.arcTo(cardX + cardW, cardY + cardH, cardX, cardY + cardH, 22);
      ctx.arcTo(cardX, cardY + cardH, cardX, cardY, 22);
      ctx.arcTo(cardX, cardY, cardX + cardW, cardY, 22);
      ctx.closePath();
      ctx.stroke();

      const forcePct = Math.round(appState.force);
      if (appState.charging) {
        ctx.fillStyle = '#D90429';
        ctx.font = '800 26px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText(`⚡ 蓄力中 ${forcePct}%`, w / 2, cardY + 40);

        ctx.fillStyle = '#F4DEC8';
        fillRoundedRect(ctx, cardX + 36, cardY + 72, cardW - 72, 18, 9);
        const barW = Math.max(18, ((cardW - 72) * forcePct) / 100);
        const barGrad = ctx.createLinearGradient(cardX + 36, 0, cardX + cardW - 36, 0);
        barGrad.addColorStop(0, '#2EC4B6');
        barGrad.addColorStop(0.5, '#FFB703');
        barGrad.addColorStop(1, '#D90429');
        ctx.fillStyle = barGrad;
        fillRoundedRect(ctx, cardX + 36, cardY + 72, barW, 18, 9);
      } else if (appState.spinning) {
        ctx.fillStyle = '#FF6B35';
        ctx.font = '800 26px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText(`🎲 幸运转盘旋转中 · 力度 ${forcePct}%`, w / 2, cardY + 60);
      } else if (appState.lastWinner && !dom.resultModal.classList.contains('hidden')) {
        ctx.fillStyle = '#FF6B35';
        fillRoundedRect(ctx, cardX + 14, cardY + 14, cardW - 28, cardH - 28, 16);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 30px "PingFang SC", "Microsoft YaHei", sans-serif';
        let winText = `🎉 今天就吃：${appState.lastWinner}`;
        if (ctx.measureText(winText).width > cardW - 56) {
          while (winText.length > 8 && ctx.measureText(winText + '…').width > cardW - 56) {
            winText = winText.slice(0, -1);
          }
          winText += '…';
        }
        ctx.fillText(winText, w / 2, cardY + cardH / 2);
      } else {
        ctx.fillStyle = '#2B2118';
        ctx.font = '800 24px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText(`🎯 准备开转 · 力度 ${forcePct}%`, w / 2, cardY + 46);
        ctx.fillStyle = '#7C6654';
        ctx.font = '600 16px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText(`当前共有 ${getActiveItems().length} 个候选菜品`, w / 2, cardY + 84);
      }

      // Watermark
      ctx.fillStyle = '#9C8570';
      ctx.font = '600 14px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText('中午吃什么 · 幸运大转盘', w / 2, h - 26);
    }

    function openRecordModal() {
      const durationText = formatRecordDuration(Date.now() - appState.recordStartAt);
      const sizeKb = appState.recordedBlobSize / 1024;
      const sizeText = sizeKb >= 1024
        ? `${(sizeKb / 1024).toFixed(2)} MB`
        : `${Math.max(1, Math.round(sizeKb))} KB`;
      dom.recordMeta.textContent = `格式 ${appState.recordedExt.toUpperCase()} · 时长 ${durationText} · 大小 ${sizeText}`;
      dom.recordPreviewVideo.src = appState.recordedUrl;
      dom.recordModal.classList.remove('hidden');
    }

    function closeRecordModal() {
      dom.recordModal.classList.add('hidden');
      dom.recordPreviewVideo.pause();
    }

    function downloadRecordedVideo() {
      if (!appState.recordedUrl) return;
      const a = document.createElement('a');
      a.href = appState.recordedUrl;
      a.download = appState.recordedFilename || buildRecordFilename(appState.title, new Date(), appState.recordedExt);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('已开始下载录屏视频');
    }

    function cleanupRecordingResources() {
      cancelAnimationFrame(appState.recordFrameId);
      appState.recordFrameId = null;
      clearInterval(appState.recordTimerId);
      appState.recordTimerId = null;
      stopAudioKeepAlive();

      if (appState.recordStream) {
        appState.recordStream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_err) {
            // Ignore track stop errors
          }
        });
        appState.recordStream = null;
      }
    }

    function stopRecording() {
      if (!appState.recording) return;
      appState.recording = false;
      updateRecordUI();
      cleanupRecordingResources();

      const recorder = appState.mediaRecorder;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (_err) {
          // Ignore stop errors
        }
      }
    }

    async function startRecording() {
      if (appState.recording) return;
      if (typeof MediaRecorder === 'undefined') {
        showToast('当前浏览器不支持网页录屏功能');
        return;
      }

      const mode = dom.recordModeSelect.value === 'screen' ? 'screen' : 'wheel';
      appState.recordMode = mode;

      let stream = null;
      if (mode === 'screen') {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
          showToast('当前浏览器或本地文件模式不支持整页录屏，请改用「转盘短视频」模式');
          return;
        }
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: 30 },
            audio: false,
            preferCurrentTab: true,
          });
        } catch (err) {
          if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
            showToast('已取消整页录屏');
          } else {
            showToast('无法启动整页录屏，可改用「转盘短视频」模式');
          }
          return;
        }
        const videoTracks = stream.getVideoTracks();
        if (videoTracks.length > 0) {
          videoTracks[0].addEventListener('ended', () => {
            if (appState.recording) {
              stopRecording();
            }
          });
        }
      } else {
        if (!appState.recordCanvas) {
          appState.recordCanvas = document.createElement('canvas');
          appState.recordCanvas.width = 720;
          appState.recordCanvas.height = 880;
          appState.recordCtx = appState.recordCanvas.getContext('2d');
        }
        if (typeof appState.recordCanvas.captureStream !== 'function') {
          showToast('当前浏览器不支持转盘视频录制');
          return;
        }

        renderRecordFrame();
        const canvasStream = appState.recordCanvas.captureStream(30);
        const tracks = [...canvasStream.getVideoTracks()];

        if (appState.soundEnabled) {
          ensureAudioContext();
          startAudioKeepAlive();
          if (appState.audioDest && appState.audioDest.stream) {
            tracks.push(...appState.audioDest.stream.getAudioTracks());
          }
        }
        stream = new MediaStream(tracks);
      }

      const { mimeType, ext } = selectRecorderMimeType();
      let recorder = null;
      try {
        recorder = mimeType
          ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2500000 })
          : new MediaRecorder(stream);
      } catch (_err) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (_fallbackErr) {
          stream.getTracks().forEach((t) => t.stop());
          stopAudioKeepAlive();
          showToast('初始化录像机失败，请更换浏览器重试');
          return;
        }
      }

      appState.recordStream = stream;
      appState.mediaRecorder = recorder;
      appState.recordChunks = [];
      appState.recordedMimeType = recorder.mimeType || mimeType || 'video/webm';
      appState.recordedExt = appState.recordedMimeType.startsWith('video/mp4') ? 'mp4' : ext;
      appState.recordStartAt = Date.now();
      appState.recording = true;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          appState.recordChunks.push(event.data);
        }
      };

      recorder.onstop = () => {
        cleanupRecordingResources();
        appState.recording = false;
        updateRecordUI();

        if (appState.recordChunks.length === 0) {
          showToast('未捕获到视频画面，请重试');
          return;
        }

        const blob = new Blob(appState.recordChunks, { type: appState.recordedMimeType });
        if (appState.recordedUrl) {
          URL.revokeObjectURL(appState.recordedUrl);
        }
        appState.recordedUrl = URL.createObjectURL(blob);
        appState.recordedBlobSize = blob.size;
        appState.recordedFilename = buildRecordFilename(appState.title, new Date(), appState.recordedExt);
        openRecordModal();
      };

      recorder.start(200);
      updateRecordUI();

      if (mode === 'wheel') {
        const tickRender = () => {
          if (!appState.recording) return;
          renderRecordFrame();
          appState.recordFrameId = requestAnimationFrame(tickRender);
        };
        appState.recordFrameId = requestAnimationFrame(tickRender);
      }

      appState.recordTimerId = setInterval(() => {
        if (appState.recording) {
          dom.recordTimer.textContent = formatRecordDuration(Date.now() - appState.recordStartAt);
        }
      }, 250);

      showToast(mode === 'screen' ? '整页录屏已开始' : '转盘短视频录制中，快点击开转吧！');
    }

    function startSpinWithForce(forcePercent) {
      const active = getActiveItems();
      if (active.length < MIN_ACTIVE_ITEMS) {
        showToast('请至少保留 2 个启用菜品再开转');
        return;
      }
      if (appState.spinning) return;

      ensureAudioContext();
      closeResultModal();

      const phys = computeSpinPhysics(forcePercent);
      appState.force = phys.force;
      updateForceUI();
      saveState();

      appState.spinning = true;
      updateSpinButtonState();

      const startAngle = appState.wheelAngle;
      appState.physics = {
        angle: startAngle,
        omega: phys.v0,
        drag: phys.drag,
        coulomb: phys.coulomb,
        stopped: false,
      };
      appState.lastTickIndex = getWinnerIndex(appState.wheelAngle, active.length);

      let lastFrame = performance.now();

      function animateSpin(now) {
        const dt = (now - lastFrame) / 1000;
        lastFrame = now;

        appState.physics = stepPhysics(appState.physics, dt);
        appState.wheelAngle = appState.physics.angle;

        const currentActive = getActiveItems();
        if (currentActive.length > 0) {
          const currentIdx = getWinnerIndex(appState.wheelAngle, currentActive.length);
          if (currentIdx !== appState.lastTickIndex) {
            appState.lastTickIndex = currentIdx;
            triggerPointerTick();
            playTickSound();
          }
        }

        drawWheel();

        if (!appState.physics.stopped) {
          appState.spinFrameId = requestAnimationFrame(animateSpin);
          return;
        }

        appState.spinning = false;
        appState.wheelAngle = ((appState.wheelAngle % TWO_PI) + TWO_PI) % TWO_PI;
        updateSpinButtonState();
        drawWheel();

        const finalActive = getActiveItems();
        if (finalActive.length === 0) return;

        const winIdx = getWinnerIndex(appState.wheelAngle, finalActive.length);
        const winner = finalActive[winIdx];
        const actualTurns = Math.abs(appState.physics.angle - startAngle) / TWO_PI;
        appState.spinMeta = { force: phys.force, turns: actualTurns };

        const nowDate = new Date();
        const hh = String(nowDate.getHours()).padStart(2, '0');
        const mm = String(nowDate.getMinutes()).padStart(2, '0');
        appState.history.unshift({
          name: winner.name,
          force: phys.force,
          time: `${hh}:${mm}`,
        });
        appState.history = appState.history.slice(0, 10);
        saveState();
        renderHistory();

        playWinSound();
        launchConfetti();
        openResultModal(winner.name);
      }

      appState.spinFrameId = requestAnimationFrame(animateSpin);
    }

    function beginCharge() {
      if (appState.spinning || appState.charging) return;
      if (getActiveItems().length < MIN_ACTIVE_ITEMS) {
        showToast('请至少保留 2 个启用菜品');
        return;
      }

      ensureAudioContext();
      appState.charging = true;
      appState.chargeStartTime = performance.now();
      appState.chargeDirection = appState.force >= 98 ? -1 : 1;

      let lastTick = performance.now();

      function tickCharge(now) {
        if (!appState.charging) return;
        const heldMs = now - appState.chargeStartTime;
        const dt = Math.min(0.05, (now - lastTick) / 1000);
        lastTick = now;

        if (heldMs >= 180) {
          dom.spinBtn.classList.add('is-charging');
          dom.centerSpinBtn.classList.add('is-charging');
          dom.forceMeterFill.classList.add('is-charging');
          dom.spinBtnText.textContent = `蓄力中 ${Math.round(appState.force)}% · 松手开转！`;

          const rate = 82; // 约 1.1 秒从 10% 充至 100%
          appState.force += appState.chargeDirection * rate * dt;
          if (appState.force >= 100) {
            appState.force = 100;
            appState.chargeDirection = -1;
          } else if (appState.force <= 10) {
            appState.force = 10;
            appState.chargeDirection = 1;
          }
          updateForceUI();
        }

        appState.chargeFrameId = requestAnimationFrame(tickCharge);
      }

      appState.chargeFrameId = requestAnimationFrame(tickCharge);
    }

    function releaseCharge(shouldLaunch) {
      if (!appState.charging) return;
      appState.charging = false;
      cancelAnimationFrame(appState.chargeFrameId);

      dom.spinBtn.classList.remove('is-charging');
      dom.centerSpinBtn.classList.remove('is-charging');
      dom.forceMeterFill.classList.remove('is-charging');
      updateSpinButtonState();

      if (shouldLaunch) {
        startSpinWithForce(Math.round(appState.force));
      }
    }

    function bindHoldButton(btn) {
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        if (typeof btn.setPointerCapture === 'function') {
          try {
            btn.setPointerCapture(e.pointerId);
          } catch (_err) {
            // Ignore capture errors
          }
        }
        beginCharge();
      });

      btn.addEventListener('pointerup', (e) => {
        e.preventDefault();
        releaseCharge(true);
      });

      btn.addEventListener('pointercancel', () => {
        releaseCharge(false);
      });

      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    function copyShareUrl() {
      const token = encodeSharePayload({
        title: appState.title,
        items: appState.items,
      });
      const base = window.location.origin === 'null'
        ? window.location.href.split('?')[0].split('#')[0]
        : `${window.location.origin}${window.location.pathname}`;
      const shareUrl = `${base}?m=${token}`;

      const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try {
          ok = document.execCommand('copy');
        } catch (_err) {
          ok = false;
        }
        document.body.removeChild(ta);
        showToast(ok ? '分享链接已复制，快发给饭搭子吧！' : '请手动复制地址栏链接分享');
      };

      if (window.history && typeof window.history.replaceState === 'function' && window.location.protocol !== 'file:') {
        window.history.replaceState(null, '', `?m=${token}`);
      }

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(shareUrl)
          .then(() => showToast('分享链接已复制，快发给饭搭子吧！'))
          .catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
    }

    function initEvents() {
      dom.wheelTitleInput.addEventListener('input', () => {
        appState.title = dom.wheelTitleInput.value.trim().slice(0, 24) || '中午吃什么？';
        document.title = `${appState.title} - 幸运大转盘`;
        saveState();
      });

      dom.soundToggle.addEventListener('click', () => {
        appState.soundEnabled = !appState.soundEnabled;
        updateSoundUI();
        saveState();
        if (appState.soundEnabled) {
          playTickSound();
        }
      });

      dom.recordToggleBtn.addEventListener('click', () => {
        if (appState.recording) {
          stopRecording();
        } else {
          startRecording();
        }
      });

      dom.stopRecordBarBtn.addEventListener('click', stopRecording);
      dom.stopRecordFromModalBtn.addEventListener('click', () => {
        closeResultModal();
        stopRecording();
      });

      dom.downloadVideoBtn.addEventListener('click', downloadRecordedVideo);
      dom.reRecordBtn.addEventListener('click', () => {
        closeRecordModal();
        startRecording();
      });
      dom.closeRecordModalBtn.addEventListener('click', closeRecordModal);
      dom.recordModal.addEventListener('click', (e) => {
        if (e.target === dom.recordModal) {
          closeRecordModal();
        }
      });

      dom.shareBtn.addEventListener('click', copyShareUrl);

      dom.dismissSharedBanner.addEventListener('click', () => {
        dom.sharedBanner.classList.add('hidden');
      });

      dom.forceSlider.addEventListener('input', () => {
        appState.force = Number(dom.forceSlider.value);
        updateForceUI();
        saveState();
      });

      document.querySelectorAll('.preset-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          appState.force = Number(btn.dataset.force);
          updateForceUI();
          saveState();
        });
      });

      bindHoldButton(dom.spinBtn);
      bindHoldButton(dom.centerSpinBtn);

      window.addEventListener('keydown', (e) => {
        if (e.code !== 'Space') return;
        const tag = (document.activeElement && document.activeElement.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (!dom.resultModal.classList.contains('hidden')) return;
        if (!dom.recordModal.classList.contains('hidden')) return;
        e.preventDefault();
        if (!appState.spaceHeld) {
          appState.spaceHeld = true;
          beginCharge();
        }
      });

      window.addEventListener('keyup', (e) => {
        if (e.code !== 'Space' || !appState.spaceHeld) return;
        appState.spaceHeld = false;
        e.preventDefault();
        releaseCharge(true);
      });

      dom.addItemForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = dom.itemInput.value.trim().slice(0, 24);
        if (!name) {
          showToast('请输入菜名');
          return;
        }
        if (appState.items.length >= MAX_ITEMS) {
          showToast(`最多添加 ${MAX_ITEMS} 个菜品`);
          return;
        }
        appState.items.push({ name, enabled: true });
        dom.itemInput.value = '';
        saveState();
        renderItems();
        drawWheel();
      });

      document.querySelectorAll('.chip-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tpl = TEMPLATES[btn.dataset.template];
          if (!tpl) return;
          appState.items = tpl.map((name) => ({ name, enabled: true }));
          saveState();
          renderItems();
          drawWheel();
          showToast(`已切换为「${btn.textContent}」模板`);
        });
      });

      dom.toggleBatchBtn.addEventListener('click', () => {
        const opening = dom.batchEditor.classList.contains('hidden');
        if (opening) {
          dom.batchTextarea.value = appState.items.map((it) => it.name).join('\n');
          dom.batchEditor.classList.remove('hidden');
          dom.batchTextarea.focus();
        } else {
          dom.batchEditor.classList.add('hidden');
        }
      });

      dom.cancelBatchBtn.addEventListener('click', () => {
        dom.batchEditor.classList.add('hidden');
      });

      dom.applyBatchBtn.addEventListener('click', () => {
        const lines = dom.batchTextarea.value
          .split(/\r?\n/)
          .map((line) => line.trim().slice(0, 24))
          .filter(Boolean)
          .slice(0, MAX_ITEMS);

        if (lines.length < MIN_ACTIVE_ITEMS) {
          showToast('批量导入至少需要 2 个菜品');
          return;
        }
        appState.items = lines.map((name) => ({ name, enabled: true }));
        dom.batchEditor.classList.add('hidden');
        saveState();
        renderItems();
        drawWheel();
        showToast(`已导入 ${lines.length} 个菜品`);
      });

      dom.shuffleBtn.addEventListener('click', () => {
        for (let i = appState.items.length - 1; i > 0; i -= 1) {
          const j = Math.floor(Math.random() * (i + 1));
          const temp = appState.items[i];
          appState.items[i] = appState.items[j];
          appState.items[j] = temp;
        }
        saveState();
        renderItems();
        drawWheel();
        showToast('菜单顺序已打乱');
      });

      dom.enableAllBtn.addEventListener('click', () => {
        appState.items.forEach((it) => {
          it.enabled = true;
        });
        saveState();
        renderItems();
        drawWheel();
        showToast('已恢复全部菜品启用');
      });

      dom.resetDefaultBtn.addEventListener('click', () => {
        appState.title = '中午吃什么？';
        dom.wheelTitleInput.value = appState.title;
        appState.items = defaultItems();
        saveState();
        renderItems();
        drawWheel();
        showToast('已恢复默认午餐菜单');
      });

      dom.clearHistoryBtn.addEventListener('click', () => {
        appState.history = [];
        saveState();
        renderHistory();
      });

      dom.acceptResultBtn.addEventListener('click', closeResultModal);

      dom.excludeAndSpinBtn.addEventListener('click', () => {
        const target = appState.lastWinner;
        const found = appState.items.find((it) => it.enabled && it.name === target);
        if (found) {
          found.enabled = false;
        }
        saveState();
        renderItems();
        drawWheel();
        closeResultModal();
        if (getActiveItems().length >= MIN_ACTIVE_ITEMS) {
          startSpinWithForce(appState.force);
        }
      });

      dom.spinAgainBtn.addEventListener('click', () => {
        closeResultModal();
        startSpinWithForce(appState.force);
      });

      dom.resultModal.addEventListener('click', (e) => {
        if (e.target === dom.resultModal) {
          closeResultModal();
        }
      });

      window.addEventListener('resize', resizeCanvases);
    }

    function bootstrap() {
      loadInitialState();
      dom.wheelTitleInput.value = appState.title;
      document.title = `${appState.title} - 幸运大转盘`;
      updateSoundUI();
      updateForceUI();
      renderItems();
      renderHistory();
      initEvents();
      resizeCanvases();
    }

    bootstrap();
  }

  const exported = {
    getWinnerIndex,
    computeSpinPhysics,
    stepPhysics,
    encodeSharePayload,
    decodeSharePayload,
    selectRecorderMimeType,
    formatRecordDuration,
    buildRecordFilename,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    global.LunchWheelCore = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
