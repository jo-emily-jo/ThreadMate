// ThreadMate content script
// 유저가 본인 프로필에서 팔로워/팔로잉 모달을 연 상태로 실행됨.
// 모달 안에서 스크롤하며 a[href^="/@"] 링크의 username만 모은다.
// Threads는 React 기반이고 클래스명이 해시여서, role/href/구조적 셀렉터만 사용.

(() => {
  if (window.__threadMateInjected) return;
  window.__threadMateInjected = true;

  const USERNAME_RE = /^\/@([a-zA-Z0-9._]+)/;
  // Threads 모달은 가상 스크롤(windowing)을 써서 화면 밖 요소를 unmount함.
  // → 끝까지 한 번에 스크롤하면 윗부분 사람들이 캡처 전에 사라짐.
  // 해결: clientHeight * STEP_SIZE_RATIO 만큼만 점진 스크롤하면서 매 스텝 harvest,
  //       끝까지 간 뒤 reverse pass로 한 번 더 훑어 unmount된 항목까지 회수.
  const STEP_SIZE_RATIO = 0.5; // 한 스텝당 clientHeight의 절반씩만 이동
  const STEP_DELAY_MS = 600; // 각 스텝 후 mount 대기
  const MAX_NO_PROGRESS = 6; // 연속으로 진척 없으면 종료
  const MAX_ITERATIONS = 200; // 안전장치
  const INIT_WAIT_MS = 1200; // 시작 시 모달 초기 렌더 보장
  const FINAL_WAIT_MS = 1500; // 종료 직전 마지막 항목 렌더 보장
  const LAZY_LOAD_WAIT_MS = 2000; // forward pass 바닥 도달 후 lazy load 대기

  let running = false;

  /** 현재 열린 모달 dialog 반환. 여러 개면 가장 마지막(최상위) 것. */
  function findDialog() {
    const dialogs = document.querySelectorAll('div[role="dialog"]');
    if (!dialogs.length) return null;
    return dialogs[dialogs.length - 1];
  }

  /**
   * 모달 안에서 스크롤 가능한 컨테이너 추정.
   * - overflow-y: auto | scroll
   * - scrollHeight > clientHeight
   * - 그 안의 프로필 링크 수 가장 많은 것 (실제 리스트 영역). 동률이면 면적 큰 것.
   */
  function findScrollContainer(dialog) {
    const all = dialog.querySelectorAll('div');
    const candidates = [];
    for (const el of all) {
      const style = getComputedStyle(el);
      const oy = style.overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      if (el.scrollHeight <= el.clientHeight) continue;
      const links = el.querySelectorAll('a[href^="/@"]').length;
      const area = el.clientHeight * el.clientWidth;
      candidates.push({ el, links, area });
    }
    if (!candidates.length) {
      if (dialog.scrollHeight > dialog.clientHeight) return dialog;
      return null;
    }
    candidates.sort((a, b) => {
      if (b.links !== a.links) return b.links - a.links;
      return b.area - a.area;
    });
    return candidates[0].el;
  }

  /** 모달 안의 모든 @username 링크에서 username 추출. lowercase 정규화. */
  function harvestUsernames(dialog, set) {
    const anchors = dialog.querySelectorAll('a[href^="/@"]');
    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      const m = href.match(USERNAME_RE);
      if (!m) continue;
      // Threads username은 대소문자 구분 없음 — DOM 들쭉날쭉 가능해서 정규화.
      const username = m[1].toLowerCase();
      // 본인 프로필 헤더 등 모달 바깥은 이미 querySelector로 제외됨.
      set.add(username);
    }
  }

  function sleep(ms) {
    return new Promise((res) => setTimeout(res, ms));
  }

  function postProgress(count) {
    try {
      chrome.runtime.sendMessage({ type: 'TM_PROGRESS', count });
    } catch (_) {
      // popup이 닫혀있으면 무시
    }
  }

  function postDebug(msg) {
    try {
      chrome.runtime.sendMessage({ type: 'TM_DEBUG', msg });
    } catch (_) {
      // popup이 닫혀있으면 무시
    }
  }

  function scrollPercent(container) {
    const denom = container.scrollHeight || 1;
    return Math.round(
      ((container.scrollTop + container.clientHeight) / denom) * 100,
    );
  }

  /**
   * 다이얼로그 DOM 구조 진단 리포트.
   * 가상 스크롤 문제인지 / 스크롤 컨테이너 잘못 잡은 문제인지 가르기 위한 정보.
   * INIT_WAIT 이후에 호출해서 초기 렌더가 끝난 상태를 본다.
   */
  function reportDialogShape(dialog, container) {
    // ── 1. dialog 전체 링크 수 vs 매치 수 vs unique 수 ──
    const rawAnchors = dialog.querySelectorAll('a[href^="/@"]');
    const matched = [];
    for (const a of rawAnchors) {
      const m = (a.getAttribute('href') || '').match(USERNAME_RE);
      if (m) matched.push(m[1].toLowerCase());
    }
    const uniqueArr = Array.from(new Set(matched));
    postDebug(
      `[dom] dialog a[href^="/@"]=${rawAnchors.length}, regex매치=${matched.length}, unique=${uniqueArr.length}`,
    );
    postDebug(
      `[dom] dialog scrollH=${dialog.scrollHeight}, clientH=${dialog.clientHeight}`,
    );

    // 첫/끝 5명 (스크롤 시작/끝 부분에 뭐가 있는지)
    if (uniqueArr.length) {
      postDebug(`[dom] first5: ${uniqueArr.slice(0, 5).join(', ')}`);
      postDebug(
        `[dom] last5: ${uniqueArr.slice(-5).join(', ')}`,
      );
    }

    // ── 2. 스크롤 컨테이너 후보 모두 나열 ─────────────
    const allEls = dialog.querySelectorAll('*');
    const scrollables = [];
    for (const el of allEls) {
      const style = getComputedStyle(el);
      const oy = style.overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      if (el.scrollHeight <= el.clientHeight) continue;
      scrollables.push(el);
    }
    postDebug(`[dom] scroll 후보 ${scrollables.length}개`);
    scrollables.forEach((el, i) => {
      const links = el.querySelectorAll('a[href^="/@"]').length;
      const mark = el === container ? '★' : ' ';
      postDebug(
        `[dom] #${i}${mark} ${el.tagName.toLowerCase()} scrollH=${el.scrollHeight}, clientH=${el.clientHeight}, links=${links}`,
      );
    });

    // ── 3. 선택된 컨테이너 vs 다이얼로그 전체 비교 ────
    const containerLinks = container.querySelectorAll('a[href^="/@"]').length;
    if (containerLinks < rawAnchors.length) {
      postDebug(
        `⚠ container 링크(${containerLinks}) < dialog 전체(${rawAnchors.length}) — 모달 밖/형제 영역에 ${rawAnchors.length - containerLinks}개 더 있음`,
      );
    } else {
      postDebug(
        `[dom] container 링크(${containerLinks}) == dialog 전체(${rawAnchors.length}) — 리스트가 한 영역에 모여있음`,
      );
    }

    // ── 4. 다이얼로그 내 region/list/aria-label 섹션 ──
    const regions = dialog.querySelectorAll(
      '[role="list"], [role="region"], [aria-label]',
    );
    postDebug(`[dom] region/list/aria 후보 ${regions.length}개`);
    let reportedRegions = 0;
    regions.forEach((r, i) => {
      if (reportedRegions >= 8) return; // 너무 많으면 자르기
      const links = r.querySelectorAll('a[href^="/@"]').length;
      const rawLabel =
        r.getAttribute('aria-label') ||
        (r.textContent || '').slice(0, 30);
      const label = rawLabel.replace(/\s+/g, ' ').trim();
      if (links === 0 && !label) return;
      reportedRegions += 1;
      postDebug(
        `[dom] region#${i} role="${r.getAttribute('role') || '-'}" "${label}" links=${links}`,
      );
    });
  }

  async function collect(kind) {
    const dialog = findDialog();
    if (!dialog) {
      return {
        ok: false,
        error:
          '팔로워/팔로잉 모달을 먼저 열어주세요. 본인 프로필에서 팔로워 또는 팔로잉을 눌러 모달이 열린 상태에서 다시 시도해주세요.',
      };
    }

    // 모달 초기 렌더링 보장 — 컨테이너 탐색 전에 대기해서 링크 수 기반 선택이 정확하도록.
    postDebug(`init wait ${INIT_WAIT_MS}ms`);
    await sleep(INIT_WAIT_MS);
    if (!document.contains(dialog)) {
      return {
        ok: false,
        error: '수집 도중 모달이 닫혔어요. 다시 시도해주세요.',
      };
    }

    const container = findScrollContainer(dialog);
    if (!container) {
      return {
        ok: false,
        error:
          '모달 안에서 스크롤 영역을 찾지 못했어요. 모달을 다시 열고 시도해주세요.',
      };
    }

    // DOM 진단 리포트 (가상 스크롤 vs 잘못된 영역 가르기)
    reportDialogShape(dialog, container);

    const collected = new Set();
    harvestUsernames(dialog, collected);
    postProgress(collected.size);
    postDebug(`초기 harvest: ${collected.size}명`);

    // ── Forward pass: 위→아래 점진적 스크롤 ──────────────────
    // clientHeight 절반씩만 이동하면서 매 스텝 harvest. 끝까지 한 방에 보내면
    // 가상 스크롤이 윗부분을 unmount해서 캡처 못 함.
    let forwardIter = 0;
    let noProgress = 0;
    let lastScrollTop = -1;

    for (forwardIter = 1; forwardIter <= MAX_ITERATIONS; forwardIter++) {
      if (!document.contains(container)) {
        return {
          ok: false,
          error: '수집 도중 모달이 닫혔어요. 다시 시도해주세요.',
        };
      }

      const before = collected.size;
      const stepSize = container.clientHeight * STEP_SIZE_RATIO;
      const maxScrollTop = container.scrollHeight - container.clientHeight;
      const newScrollTop = Math.min(container.scrollTop + stepSize, maxScrollTop);

      container.scrollTop = newScrollTop;
      await sleep(STEP_DELAY_MS);
      if (!document.contains(container)) break;

      harvestUsernames(dialog, collected);
      postProgress(collected.size);

      const grew = collected.size > before;
      const scrolled = newScrollTop > lastScrollTop;

      if (forwardIter % 5 === 0 || !grew) {
        postDebug(
          `forward iter=${forwardIter}, scroll=${scrollPercent(container)}%, collected=${collected.size}, grew=${grew}, scrolled=${scrolled}`,
        );
      }

      if (!grew && !scrolled) {
        noProgress += 1;
        if (noProgress >= MAX_NO_PROGRESS) {
          postDebug(`forward: ${MAX_NO_PROGRESS}회 연속 진척 없음 → 종료`);
          break;
        }
      } else {
        noProgress = 0;
      }

      lastScrollTop = newScrollTop;
    }

    // 바닥 도달 후 lazy load 마지막 대기
    postDebug(`bottom reached, lazy load wait ${LAZY_LOAD_WAIT_MS}ms`);
    await sleep(LAZY_LOAD_WAIT_MS);
    if (document.contains(container)) {
      const beforeLazy = collected.size;
      harvestUsernames(dialog, collected);
      postProgress(collected.size);
      if (collected.size > beforeLazy) {
        postDebug(`lazy harvest로 +${collected.size - beforeLazy}명 추가 발견`);
      }
    }

    // ── Reverse pass: 아래→위 점진적 스크롤 ─────────────────
    // forward에서 unmount된 윗부분 항목을 다시 mount시켜 회수.
    postDebug(`reverse pass 시작 (현재 ${collected.size}명)`);
    let reverseIter = 0;
    const reverseLimit = Math.floor(MAX_ITERATIONS / 2);

    for (reverseIter = 1; reverseIter <= reverseLimit; reverseIter++) {
      if (!document.contains(container)) break;

      const before = collected.size;
      const stepSize = container.clientHeight * STEP_SIZE_RATIO;
      const newScrollTop = Math.max(container.scrollTop - stepSize, 0);

      container.scrollTop = newScrollTop;
      await sleep(STEP_DELAY_MS);
      if (!document.contains(container)) break;

      harvestUsernames(dialog, collected);
      postProgress(collected.size);

      const grew = collected.size > before;
      if (reverseIter % 5 === 0 || grew) {
        postDebug(
          `reverse iter=${reverseIter}, scroll=${scrollPercent(container)}%, collected=${collected.size}, grew=${grew}`,
        );
      }

      if (newScrollTop === 0) {
        postDebug(`reverse: 맨 위 도달 → 종료`);
        break;
      }
    }

    // ── 최종 패딩: 마지막 항목 렌더 마저 기다리고 한 번 더 추출 ──
    postDebug(`final wait ${FINAL_WAIT_MS}ms`);
    await sleep(FINAL_WAIT_MS);
    if (document.contains(container)) {
      const beforeFinal = collected.size;
      harvestUsernames(dialog, collected);
      postProgress(collected.size);
      if (collected.size > beforeFinal) {
        postDebug(`final harvest로 +${collected.size - beforeFinal}명 추가 발견`);
      }
    }

    postDebug(
      `종료: forward=${forwardIter}, reverse=${reverseIter}, collected=${collected.size}`,
    );

    return {
      ok: true,
      kind,
      usernames: Array.from(collected),
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'TM_PING') {
      sendResponse({ ok: true, pong: true });
      return; // sync 응답
    }

    if (msg.type === 'TM_START_COLLECT') {
      if (running) {
        sendResponse({ ok: false, error: '이미 수집 중이에요.' });
        return;
      }
      running = true;
      collect(msg.kind)
        .then((result) => {
          running = false;
          sendResponse(result);
        })
        .catch((e) => {
          running = false;
          sendResponse({ ok: false, error: String(e && e.message || e) });
        });
      return true; // async 응답
    }
  });
})();
