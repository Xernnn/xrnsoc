/* Bootstrap: load state, apply it, and keep applying it as the site navigates. */
(function (root) {
  'use strict';

  var store = root.BFX_STORE;
  var engine = root.BFX_ENGINE;
  var picker = root.BFX_PICKER;

  /* A site whose rules are not written yet: nothing to apply, nothing to pick. */
  if (!engine.site) return;

  var current = null;
  var resumeTimer = null;

  /* A timed pause ends by itself: the settings read as running once its
   * time is up, and the page takes them then. A tab in the background may
   * have its timer held back by the browser, so coming to the front checks
   * too (the background page also writes the end of the pause, which every
   * tab hears). */
  function applyState(state) {
    current = state;
    engine.apply(state);
    guardRoute();
    clearTimeout(resumeTimer);
    if (state.pausedUntil) {
      resumeTimer = setTimeout(pauseOver, Math.max(0, state.pausedUntil - Date.now()) + 50);
    }
  }

  function pauseOver() {
    if (current && current.pausedUntil && current.pausedUntil <= Date.now()) applyState(store.merge(current));
  }

  /* Pages that are blocked outright rather than trimmed. On a page load this
   * runs as soon as settings are read, early in parsing; on in-app navigation,
   * within a second, from the route watcher below. */
  function guardRoute() {
    var to = engine.redirectFor(current, location);
    if (to) location.replace(to);
  }

  store.get().then(applyState);
  store.onChange(applyState);

  /* Every supported site is a single-page app: the address changes with no
   * page load, which matters for custom rules scoped to one page and for
   * rules that read the address (X's People tabs are ?f=user). Patching
   * history.pushState would not help — a content script runs in its own JS
   * world and never sees the page's own calls — so watch the URL instead.
   * Once a second, one string comparison; not in a tab behind another, which
   * looks as it is shown. */
  var lastPath = location.pathname + location.search;
  function onRoute() {
    if (location.pathname + location.search === lastPath) return;
    lastPath = location.pathname + location.search;
    guardRoute();
    engine.route();
  }
  var watching = 0;
  function watchRoute() {
    clearInterval(watching);
    watching = document.hidden ? 0 : setInterval(onRoute, 1000);
  }
  watchRoute();
  window.addEventListener('popstate', function () { setTimeout(onRoute, 0); });
  document.addEventListener('visibilitychange', function () {
    watchRoute();
    if (document.hidden) return;
    pauseOver();
    onRoute();
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    switch (msg && msg.type) {
      case 'bfx:pick':
        picker.start();
        sendResponse({ ok: true });
        break;
      case 'bfx:stopPick':
        picker.stop();
        sendResponse({ ok: true });
        break;
      case 'bfx:status':
        sendResponse({
          ok: true,
          hidden: engine.hiddenCount(),
          stats: engine.stats(),
          picking: picker.isActive(),
          said: picker.said(),
          path: location.pathname
        });
        break;
      case 'bfx:rescan':
        engine.refresh();
        sendResponse({ ok: true });
        break;
      default:
        return false;
    }
    return true;
  });
})(typeof self !== 'undefined' ? self : this);
