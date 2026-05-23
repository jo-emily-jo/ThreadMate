// ThreadMate popup
// 스토리지 스키마:
//   followers      = { list: string[], at: number }   현재 팔로워 스냅샷
//   following      = { list: string[], at: number }   현재 팔로잉 스냅샷
//   prevFollowers  = { list: string[], at: number }   직전 정산 시점의 팔로워 (뒷삭 탐지용)

const THREADS_HOSTS = new Set(['www.threads.com', 'www.threads.net']);

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// 디버그 패널은 v0.2.0에서 제거. 호출부는 그대로 두고 함수만 no-op으로 유지해
// 만약을 위한 호출이 있어도 안전하게 무시되도록 한다.
function dbg(_msg) {}

const el = {
  screens: $$('.screen'),
  // home
  statusFollowers: $('#status-followers'),
  statusFollowing: $('#status-following'),
  btnCollectFollowers: $('#btn-collect-followers'),
  btnCollectFollowing: $('#btn-collect-following'),
  btnAnalyze: $('#btn-analyze'),
  btnReset: $('#btn-reset'),
  hint: $('#hint'),
  // progress
  progressLabel: $('#progress-label'),
  progressCount: $('#progress-count'),
  // result
  btnBack: $('#btn-back'),
  countMukti: $('#count-mukti'),
  descMukti: $('#desc-mukti'),
  listMukti: $('#list-mukti'),
  subNotFollowing: $('#sub-not-following'),
  countNotFollowing: $('#count-not-following'),
  listNotFollowing: $('#list-not-following'),
};

// ── screen switching ────────────────────────────────────
function showScreen(name) {
  for (const s of el.screens) {
    s.setAttribute('data-active', s.id === `screen-${name}` ? 'true' : 'false');
  }
}

// ── storage ─────────────────────────────────────────────
function getState() {
  return chrome.storage.local.get(['followers', 'following', 'prevFollowers']);
}

function setKind(kind, list) {
  return chrome.storage.local.set({ [kind]: { list, at: Date.now() } });
}

// ── formatting ──────────────────────────────────────────
function fmtCount(n) {
  return `${n.toLocaleString('ko-KR')}명`;
}

function fmtTime(at) {
  if (!at) return '';
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ── home render ─────────────────────────────────────────
function renderStatus(node, snap) {
  if (snap && Array.isArray(snap.list)) {
    node.textContent = `${fmtCount(snap.list.length)} · ${fmtTime(snap.at)}`;
    node.setAttribute('data-has', 'true');
  } else {
    node.textContent = '아직 없어요';
    node.removeAttribute('data-has');
  }
}

async function renderHome() {
  const { followers, following } = await getState();
  dbg(
    `현재 상태: followers=${followers?.list?.length ?? 0}, following=${following?.list?.length ?? 0}`,
  );
  renderStatus(el.statusFollowers, followers);
  renderStatus(el.statusFollowing, following);
  el.btnAnalyze.disabled = !(followers && following);
}

function setHint(text, isError = false) {
  el.hint.textContent = text;
  el.hint.classList.toggle('is-error', !!isError);
}

// ── tabs / content script bootstrap ─────────────────────
async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isThreadsUrl(url) {
  try {
    const u = new URL(url || '');
    return THREADS_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

async function ping(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'TM_PING' });
    return !!pong?.ok;
  } catch {
    return false;
  }
}

async function ensureContentScript(tabId) {
  if (await ping(tabId)) return true;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/scraper.js'],
    });
  } catch {
    return false;
  }
  return await ping(tabId);
}

// ── progress listener (runtime broadcasts from content) ─
function makeProgressListener() {
  return (msg) => {
    if (msg?.type === 'TM_PROGRESS' && typeof msg.count === 'number') {
      el.progressCount.textContent = String(msg.count);
    }
    // TM_DEBUG는 scraper가 계속 보낼 수 있지만 v0.2.0부터 무시한다.
  };
}

// ── collection flow ─────────────────────────────────────
let collecting = false;

async function collect(kind) {
  dbg(`runScrape 시작: type=${kind}`);
  if (collecting) return;
  collecting = true;

  try {
    const tab = await getActiveTab();
    if (!tab?.id || !isThreadsUrl(tab.url)) {
      setHint('threads.com 탭에서 사용해주세요.', true);
      return;
    }

    const ready = await ensureContentScript(tab.id);
    if (!ready) {
      setHint(
        '페이지가 아직 준비되지 않았어요. 새로고침 후 다시 시도해주세요.',
        true,
      );
      return;
    }

    el.progressLabel.textContent =
      kind === 'followers' ? '팔로워 모으는 중...' : '팔로잉 모으는 중...';
    el.progressCount.textContent = '0';
    showScreen('progress');

    const progressListener = makeProgressListener();
    chrome.runtime.onMessage.addListener(progressListener);

    let result;
    try {
      result = await chrome.tabs.sendMessage(tab.id, {
        type: 'TM_START_COLLECT',
        kind,
      });
    } catch (e) {
      setHint('수집 중 통신이 끊겼어요. 다시 시도해주세요.', true);
      return;
    } finally {
      chrome.runtime.onMessage.removeListener(progressListener);
    }

    if (result?.ok) {
      dbg(
        `scraper 응답: kind=${result.kind}, count=${result.usernames.length}`,
      );
      dbg(`저장: key=${kind}, count=${result.usernames.length}`);
      await setKind(kind, result.usernames);
      const label = kind === 'followers' ? '팔로워' : '팔로잉';
      setHint(`${label} ${result.usernames.length}명 수집 완료.`, false);
    } else {
      setHint(result?.error || '수집에 실패했어요.', true);
    }
  } finally {
    collecting = false;
    await renderHome();
    showScreen('home');
  }
}

// ── analysis ────────────────────────────────────────────
function diff(a, b) {
  const bSet = new Set(b);
  return a.filter((x) => !bSet.has(x));
}

function intersect(a, b) {
  const bSet = new Set(b);
  return a.filter((x) => bSet.has(x));
}

async function analyze() {
  const { followers, following, prevFollowers } = await getState();
  if (!followers || !following) return;

  // Threads username 은 대소문자 구분 없음. 비교 전 양쪽 모두 lowercase 정규화.
  // (옛 스크래퍼로 저장된 스냅샷에 대소문자 섞여있어도 안전하게 비교 가능)
  const norm = (list) => list.map((u) => u.toLowerCase());
  const followersList = norm(followers.list);
  const followingList = norm(following.list);

  // Not following back: 내가 팔로우하는데 나를 안 팔로우 (첫 분석부터 표시 가능)
  const notFollowingBack = diff(followingList, followersList);
  const intersectCount = intersect(followersList, followingList).length;
  dbg(
    `analyze: followers=${followersList.length}, following=${followingList.length}, intersect=${intersectCount}, notFollowingBack=${notFollowingBack.length}`,
  );

  // Followers who left (= 뒷삭): 이전엔 팔로워였는데 지금 없는 사람 ∩ 내가 여전히 팔로우 중
  const hadPrev = !!prevFollowers;
  let leavers = [];
  if (hadPrev) {
    const prevList = norm(prevFollowers.list);
    const gone = diff(prevList, followersList);
    leavers = intersect(gone, followingList);
  }

  // 다음 정산 때 비교하도록 정규화된 현재 팔로워를 스냅샷으로 저장
  await chrome.storage.local.set({
    prevFollowers: { list: followersList, at: Date.now() },
  });

  renderResult({ leavers, notFollowingBack, hadPrev });
  showScreen('result');
}

// ── result render ───────────────────────────────────────
function renderResult({ leavers, notFollowingBack, hadPrev }) {
  // 메인: Followers who left
  if (!hadPrev) {
    el.countMukti.textContent = '–';
    el.descMukti.textContent =
      '맞팔이었다가 본인만 몰래 언팔한 계정을 잡아드려요.';
    renderFirstRunNotice(el.listMukti);
  } else {
    el.countMukti.textContent = String(leavers.length);
    el.descMukti.textContent =
      '맞팔이었다가 본인만 몰래 언팔한 계정이에요.';
    renderList(el.listMukti, leavers, '뒷삭 발견 못했어요. 평화롭네요.');
  }

  // 보조: Not following back (접힌 상태로)
  el.countNotFollowing.textContent = String(notFollowingBack.length);
  el.subNotFollowing.open = false;
  renderList(
    el.listNotFollowing,
    notFollowingBack,
    '전부 맞팔이에요. 깔끔!',
  );
}

function renderFirstRunNotice(ul) {
  ul.innerHTML = '';
  const li = document.createElement('li');
  li.className = 'first-run-notice';
  const strong = document.createElement('strong');
  strong.textContent = '다음 정산부터 잡힙니다';
  const text = document.createTextNode(
    '지금 시점의 팔로워 명단을 스냅샷으로 저장했어요. 다음에 정산하면 그 사이 사라진 사람들을 찾아드릴게요.',
  );
  li.append(strong, text);
  ul.appendChild(li);
}

function renderList(ul, usernames, emptyMsg) {
  ul.innerHTML = '';
  if (!usernames.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = emptyMsg;
    ul.appendChild(li);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const u of usernames) frag.appendChild(makeUserItem(u));
  ul.appendChild(frag);
}

function makeUserItem(username) {
  const li = document.createElement('li');
  const a = document.createElement('a');
  a.className = 'user-item';
  a.href = `https://www.threads.com/@${username}`;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';

  const avatar = document.createElement('div');
  avatar.className = 'user-avatar';
  avatar.textContent = (username[0] || '?').toUpperCase();

  const handle = document.createElement('span');
  handle.className = 'user-handle';
  handle.textContent = `@${username}`;

  const arrow = document.createElement('span');
  arrow.className = 'user-arrow';
  arrow.textContent = '↗';

  a.append(avatar, handle, arrow);

  a.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: a.href });
  });

  li.appendChild(a);
  return li;
}

// ── reset ───────────────────────────────────────────────
async function resetAll() {
  if (!confirm('수집한 명단과 이전 스냅샷이 모두 사라져요. 진행할까요?')) return;
  await chrome.storage.local.clear();
  await renderHome();
  setHint('초기화 완료. 다시 수집해주세요.', false);
}

// ── init ────────────────────────────────────────────────
async function init() {
  await renderHome();

  el.btnCollectFollowers.addEventListener('click', () => collect('followers'));
  el.btnCollectFollowing.addEventListener('click', () => collect('following'));
  el.btnAnalyze.addEventListener('click', analyze);
  el.btnBack.addEventListener('click', async () => {
    await renderHome();
    showScreen('home');
  });
  el.btnReset.addEventListener('click', resetAll);
}

init();
