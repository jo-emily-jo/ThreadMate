// ThreadMate background service worker.
//
// 실제 메시지 라우팅은 필요 없다:
//   - popup → content : chrome.tabs.sendMessage 로 직접 호출
//   - content → popup : chrome.runtime.sendMessage broadcast 로 직접 푸시
// content script 주입도 popup 쪽 ensureContentScript() 에서 처리한다.
//
// 그래서 이 worker 는 설치 hook 만 담당한다 (manifest 가 요구해서 존재).

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') {
    console.log('[ThreadMate] 설치 완료. threads.com 에서 사용해주세요.');
  }
});
