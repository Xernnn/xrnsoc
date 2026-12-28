/* The rule engine, shared by every site.
 *
 * Two mechanisms, deliberately:
 *   1. An injected <style> sheet for everything expressible in CSS. Zero
 *      per-frame cost, survives a site's re-renders for free, and applied at
 *      document_start so hidden things never flash into view. Picked rules,
 *      which say whom someone hides, are kept out of the page: the background
 *      page injects them, one sheet each (see "picked rules" below).
 *   2. A debounced MutationObserver for the handful of things CSS cannot see:
 *      "is this post an ad?", "does this post contain a word I banned?".
 *
 * What a post is, which switches exist and how a site's ads give themselves
 * away come from the site's rule pack (src/sites/<id>.js). The engine hands
 * each pack the same small API (see `api` below).
 */
(function (root) {
  'use strict';

  var SITES = root.BFX_SITES;
  var STORE = root.BFX_STORE;
  var STYLE_ID = 'bfx-style';
  /* What is hidden is marked with attributes, never classes. React rewrites
   * an element's class list whenever it re-renders it (hover, scroll, new
   * data), which silently un-hid ads that had been hidden with a class.
   * Attributes it did not set, it leaves alone. */
  var BY = 'data-bfx-hidden-by';
  var NOTE = 'data-bfx-note';
  var REVEALED = 'data-bfx-revealed';
  var HIDDEN = '[' + BY + ']';

  /* The rule pack for the site this page is on; null on a site without one. */
  var site = SITES.get(SITES.forHost(location.hostname));
  var UNITS = site ? site.units : null;
  var SILENT = (site && site.silent) || {};

  var state = null;        // the current site's view of them (STORE.view)
  var generation = 0;      // bumped on every settings change, invalidates marks
  var observer = null;
  var pending = false;
  var jsRules = [];        // active heuristics, recomputed on apply()
  var keywords = [];       // compiled once per apply(), not once per frame
  var offHere = {};        // switches the pack leaves off on this page

  /* A switch is on here when it is on in the settings and the site's pack
   * does not leave it off on this page (site.leaveOut: Facebook's chats keep
   * the reels and short lines friends send). A pack whose leaveOut reads the
   * address gives a pageKey that changes with it, so a new page redoes it. */
  function onHere(s, id) {
    return !!s.presets[id] && !offHere[id];
  }

  /* ------------------------------------------------------------ styles -- */

  function styleEl() {
    var el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      // documentElement, not head: at document_start there is no head yet.
      (document.head || document.documentElement).appendChild(el);
    }
    return el;
  }

  /* A hidden post that keeps a one-line bar in its place. Higher specificity
   * than the plain hidden rule, so it wins without fighting over order. The
   * colours are Facebook's variables, with neutral fallbacks elsewhere. */
  var PLACEHOLDER = HIDDEN + '[' + NOTE + ']';
  /* Sites set display with !important of their own (Twitch's layout
   * components), and a page rule of the same specificity that loads later
   * wins. Every hide rule therefore carries one id's worth of specificity
   * that never changes what it matches; the "show" bar carries two, so it
   * still beats the rule that hid its post. */
  var BOOST = ':not(#bfx-z)';
  var BOOST2 = BOOST + ':not(#bfx-y)';

  /* A selector with a top-level comma is a list: boost the whole list. One
   * with a space at the end (a picked rule from an older import) would boost
   * as "x :not(#bfx-z)", everything inside x; it is trimmed first. */
  function boosted(sel) {
    sel = sel.trim();
    var depth = 0;
    var quote = '';
    for (var i = 0; i < sel.length; i++) {
      var c = sel.charAt(i);
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) return ':is(' + sel + ')' + BOOST;
    }
    return sel + BOOST;
  }

  var PLACEHOLDER_CSS = [
    PLACEHOLDER + BOOST2 + '{display:block !important;cursor:pointer}',
    PLACEHOLDER + BOOST2 + ' > *{display:none !important}',
    PLACEHOLDER + '::before{content:attr(' + NOTE + ');display:block;' +
      'margin:0 0 12px;padding:9px 14px;border-radius:8px;' +
      'background:var(--card-background,#f0f2f5);color:var(--secondary-text,#65676b);' +
      'font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}',
    PLACEHOLDER + ':hover::before{color:var(--primary-text,#050505)}'
  ].join('\n');

  function buildCss(s) {
    var out = [
      HIDDEN + BOOST + '{display:none !important}',
      /* Feeds that divide posts with <hr> (Reddit) would stack the lines of
       * the posts around one that is gone. */
      HIDDEN + ':not([' + NOTE + ']) + hr' + BOOST + '{display:none !important}'
    ];
    if (!s.enabled) return out.join('\n');
    if (s.placeholders) out.push(PLACEHOLDER_CSS);

    var selectors = [];

    site.presets.forEach(function (rule) {
      if (!onHere(s, rule.id)) return;
      if (rule.css) selectors = selectors.concat(rule.css);
      /* A rule's own CSS, or a function of the settings that writes it
       * (Pause feed's bar names its number). */
      if (rule.style) out.push(typeof rule.style === 'function' ? rule.style(s) : rule.style);
    });

    /* One selector per line: an invalid selector kills only its own rule,
     * not the whole sheet. Sites change; rules will break individually. */
    selectors.forEach(function (sel) {
      out.push(boosted(sel) + '{display:none !important}');
    });

    return out.join('\n');
  }

  /* ------------------------------------------------------ picked rules -- */

  /* Picked rules come from the person or from a backup file. Sharing a sheet,
   * a selector the browser reads differently from STORE.validSelector would
   * take every rule after it down with it, so each one gets a stylesheet of
   * its own, where it can only ever break itself.
   *
   * They also say whom and what the person hides, and a site's scripts can
   * read anything in its DOM, <style> included. So these sheets never go in
   * the page: the background page injects them (chrome.scripting.insertCSS),
   * where the page can neither read nor remove them, as user styles, whose
   * !important no rule of the site's outranks. The price is a round trip:
   * they land a moment after the page's own sheet. */
  var injected = [];       // the css of each picked rule the background applied
  var maybe = [];          // sent, but the answer never came: it may be in or not
  var wanted = [];         // what the last apply() asked for
  var sending = false;     // a change is on its way there

  function pickedCss(s) {
    var out = [];
    if (!s.enabled) return out;
    var path = location.pathname;
    s.custom.forEach(function (rule) {
      if (rule.enabled === false) return;
      if (rule.scope === 'path' && rule.path !== path) return;
      /* Stored selectors can come from an imported file, or predate today's
       * check; one that does not parse, or leaves a comment or a string
       * open, could close its rule and smuggle in CSS of its own. */
      if (!STORE.validSelector(rule.selector)) return;
      var css = boosted(rule.selector) + '{display:none !important}';
      if (out.indexOf(css) === -1) out.push(css);
    });
    return out;
  }

  function applyPicked(list) {
    wanted = list;
    if (!sending) sendPicked();
  }

  /* One change at a time, each the difference between what is applied and
   * what is wanted by then. One that fails is tried again with the next
   * change of settings or page. Its sheets may have gone in all the same,
   * so they are named as `again`: the background takes a copy out before
   * putting one in, and takes one out that is no longer wanted. Every other
   * sheet costs one call. */
  function sendPicked() {
    var add = wanted.filter(function (css) { return injected.indexOf(css) === -1; });
    var remove = injected.concat(maybe).filter(function (css, i, all) {
      return wanted.indexOf(css) === -1 && all.indexOf(css) === i;
    });
    if (!add.length && !remove.length) return;
    var again = add.filter(function (css) { return maybe.indexOf(css) !== -1; });
    sending = true;
    var done = function (ok) {
      sending = false;
      if (!ok) {
        maybe = maybe.concat(add.filter(function (css) { return maybe.indexOf(css) === -1; }));
        return;
      }
      maybe = maybe.filter(function (css) { return add.indexOf(css) === -1 && remove.indexOf(css) === -1; });
      injected = injected.filter(function (css) { return remove.indexOf(css) === -1; }).concat(add);
      sendPicked();
    };
    try {
      chrome.runtime.sendMessage({ type: 'bfx:css', add: add, remove: remove, again: again }, function (res) {
        void chrome.runtime.lastError;   // the background page was not reached
        done(!!(res && res.ok));
      });
    } catch (e) {
      done(false);                       // the extension was reloaded under this page
    }
  }

  /* ------------------------------------------------------ shadow roots -- */

  /* Some sites keep parts of a post inside open shadow roots (Reddit's vote
   * counts and action bar), where the page stylesheet cannot reach. A rule
   * lists { host, css } pairs; each matching host gets one <style> of its own
   * inside its shadow root, rewritten when the rules change and checked on
   * every scan for hosts that are new or re-rendered. */
  var shadowCss = {};       // host selector -> css from the rules that are on
  var SHADOW_HOSTS = [];    // every host selector this site's rules use
  if (site) {
    site.presets.forEach(function (rule) {
      (rule.shadow || []).forEach(function (sh) {
        if (SHADOW_HOSTS.indexOf(sh.host) === -1) SHADOW_HOSTS.push(sh.host);
      });
    });
  }

  function collectShadow(s) {
    var out = {};
    if (!s.enabled) return out;
    site.presets.forEach(function (rule) {
      if (!onHere(s, rule.id) || !rule.shadow) return;
      rule.shadow.forEach(function (sh) {
        out[sh.host] = (out[sh.host] || '') + sh.css + '\n';
      });
    });
    return out;
  }

  function styleShadowRoots() {
    SHADOW_HOSTS.forEach(function (host) {
      var text = shadowCss[host] || '';
      document.querySelectorAll(host).forEach(function (el) {
        var root = el.shadowRoot;
        if (!root) return;
        var style = root.querySelector('style[data-bfx]');
        if (!style) {
          if (!text) return;
          style = document.createElement('style');
          style.setAttribute('data-bfx', '');
          root.appendChild(style);
        }
        if (style.textContent !== text) style.textContent = text;
      });
    });
  }

  function hasShadowRules() {
    return Object.keys(shadowCss).some(function (h) { return shadowCss[h]; });
  }

  /* --------------------------------------------------------- utilities -- */

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    // Ad labels hide decoy letters off-screen or at zero size.
    if (cs.position === 'absolute' && (parseFloat(cs.left) < -500 || parseFloat(cs.top) < -500)) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    return true;
  }

  /* Text as a human actually sees it, with hidden decoy characters dropped. */
  function visibleText(el, limit) {
    limit = limit || 120;
    var out = '';
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      var value = node.nodeValue;
      if (!value || !value.trim()) continue;
      if (!isVisible(node.parentElement)) continue;
      out += value;
      if (out.length > limit) break;
    }
    return out.trim();
  }

  /* Text in a post that nobody sees: hidden decoys (Facebook hides the word
   * "Facebook" thirty-odd times in every post), icon titles ("Shared with
   * Public"), plus whatever the site adds. */
  var UNSEEN = '[aria-hidden="true"], svg, script, style' + (site && site.unseen ? ', ' + site.unseen : '');
  var BODY = (site && site.body) || '';

  /* The words a reader of the post actually sees. Word blocks match against
   * this, or blocking "public" or "Facebook" would hide every post. */
  function readableText(unit) {
    var out = '';
    var walker = document.createTreeWalker(unit, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        return n.matches(UNSEEN) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
    });
    var node;
    while ((node = walker.nextNode())) out += node.nodeValue;
    return out;
  }

  /* Words a unit holds outside its text, which word blocks read too: a pack
   * may name them (site.words). TikTok's newer player keeps a video's
   * description only in its poster's alt text. */
  function wordsOf(unit) {
    return (site && site.words && site.words(unit)) || '';
  }

  /* How much a unit says, to tell an empty shell and a change. */
  function sizeOf(unit) {
    return unit.textContent.length + wordsOf(unit).length;
  }

  /* A comment, or a shared post quoted inside this one. */
  function isNestedArticle(el, unit) {
    if (el.getAttribute('role') !== 'article' || el === unit) return false;
    var outer = el.parentElement && el.parentElement.closest('[role="article"]');
    return !!outer && (outer === unit || unit.contains(outer));
  }

  /* The top of a unit with the post body (the site's `body` selector),
   * comments and unseen text cut out: the section header ("Suggested for
   * you") and the author line ("Ana commented on this") are what identify a
   * kind of post. Matching here instead of the whole text means a post that
   * merely mentions the phrase is left alone. */
  function headText(unit, limit) {
    var out = '';
    var walker = document.createTreeWalker(unit, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        if ((BODY && n.matches(BODY)) || n.matches(UNSEEN) || isNestedArticle(n, unit)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      }
    });
    var node;
    while ((node = walker.nextNode()) && out.length < limit) {
      out += node.nodeValue;
    }
    return out.slice(0, limit).replace(/\s+/g, ' ').toLowerCase();
  }

  /* feedText phrases are listed per language; every language is tried, so a
   * page whose lang attribute is missing or wrong still works. Flattened and
   * lowercased once per rule. */
  function phrasesOf(rule) {
    if (!rule.__bfxPhrases) {
      var p = rule.phrases || [];
      var list = Array.isArray(p) ? p : Object.keys(p).reduce(function (acc, lang) {
        return acc.concat(p[lang]);
      }, []);
      rule.__bfxPhrases = list.map(function (x) { return x.toLowerCase(); });
    }
    return rule.__bfxPhrases;
  }

  /* Everything hidden by code since the last settings change, so a marker
   * that something else removes can be put back on the next scan. */
  var hiddenEls = new Set();

  function mark(el, why, note) {
    el.setAttribute(BY, why);
    if (note) el.setAttribute(NOTE, note);
  }

  function hide(el, why, note) {
    if (!el || el.hasAttribute(BY)) return;
    var text = note && state && state.placeholders ? 'Hidden · ' + note : null;
    mark(el, why, text);
    el.__bfxHide = { why: why, note: text };
    hiddenEls.add(el);
  }

  /* Put back any marker that was stripped from something still on the page. */
  function reassert() {
    hiddenEls.forEach(function (el) {
      if (!el.isConnected) { hiddenEls.delete(el); return; }
      if (!el.hasAttribute(BY) && !el.hasAttribute(REVEALED)) mark(el, el.__bfxHide.why, el.__bfxHide.note);
    });
  }

  function unhide(el) {
    el.removeAttribute(BY);
    el.removeAttribute(NOTE);
    el.__bfxHide = null;
    hiddenEls.delete(el);
  }

  function unhideAll() {
    document.querySelectorAll(HIDDEN).forEach(unhide);
    hiddenEls.clear();
  }

  /* Clicking a placeholder shows the post and keeps it shown for the life of
   * the page, across settings changes. The post's children are display:none,
   * so the click always lands on the unit itself. */
  document.addEventListener('click', function (e) {
    var el = e.target;
    if (!el || !el.matches || !el.matches(PLACEHOLDER)) return;
    if (document.documentElement.hasAttribute('data-bfx-picking')) return;
    e.preventDefault();
    e.stopPropagation();
    unhide(el);
    el.setAttribute(REVEALED, '');
  }, true);

  /* ------------------------------------------------------- autoplay -- */

  /* Sites start videos as they scroll into view. With the switch on, a video
   * that starts playing by itself is paused again. One the person started
   * plays on, through every pause and restart its site makes (an ad break,
   * a player rebuilt), until it is given a new source. Started by the
   * person: within GESTURE_MS of a press or a play key anywhere, or within
   * ON_VIDEO_MS of a click or play key on that video, for a site that takes
   * its time to start it. Media events do not bubble, but capturing
   * listeners on the document still see them. */
  var GESTURE_MS = 1500;
  var ON_VIDEO_MS = 5000;
  var lastGesture = 0;
  var lastAim = null;      // where the last click or play key went: { at, x, y, target }

  var PLAY_KEYS = { 'Enter': true, ' ': true, 'k': true, 'K': true, 'MediaPlayPause': true, 'MediaPlay': true };

  function typing(el) {
    return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  /* Only the person's own: a page that makes up a pointerdown before it
   * starts a video would get its autoplay past the switch. A k typed into a
   * box is a letter. A press is not aimed at anything: on a phone, every
   * scroll starts with one. */
  function noteGesture(e) {
    if (!e.isTrusted) return;
    if (e.type === 'keydown' && (!PLAY_KEYS[e.key] || (/^k$/i.test(e.key) && typing(e.target)))) return;
    lastGesture = Date.now();
    if (e.type === 'pointerdown') return;
    var path = e.composedPath ? e.composedPath() : [];
    lastAim = { at: lastGesture, x: e.clientX, y: e.clientY, target: path[0] || e.target };
  }
  document.addEventListener('pointerdown', noteGesture, true);
  document.addEventListener('click', noteGesture, true);
  document.addEventListener('keydown', noteGesture, true);

  function area(el) {
    var r = el.getBoundingClientRect();
    return r.width * r.height;
  }

  /* A click inside the video's box (its controls are drawn over it), or a
   * key on the video, on something in it, or on its player around it. */
  function aimedAt(video, aim) {
    var t = aim.target;
    if (t === video || (t && t.nodeType === 1 && video.contains(t))) return true;
    if (typeof aim.x === 'number') {
      var r = video.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && aim.x >= r.left && aim.x <= r.right && aim.y >= r.top && aim.y <= r.bottom;
    }
    return !!t && t.nodeType === 1 && t !== document.body && t !== document.documentElement &&
      t.contains(video) && area(t) <= 2 * area(video);
  }

  function startedByPerson(video) {
    var now = Date.now();
    if (now - lastGesture < GESTURE_MS) return true;
    return !!lastAim && now - lastAim.at < ON_VIDEO_MS && aimedAt(video, lastAim);
  }

  function onPlay(e) {
    var video = e.target;
    if (!state || !state.enabled || !state.presets.noAutoplay) return;
    if (!video || video.tagName !== 'VIDEO') return;
    if (video.__bfxStarted || startedByPerson(video)) { video.__bfxStarted = true; return; }
    video.pause();
  }
  document.addEventListener('play', onPlay, true);

  /* A feed that moves its player on to the next post gives it a new source. */
  function onEmptied(e) {
    if (e.target && e.target.tagName === 'VIDEO') e.target.__bfxStarted = false;
  }
  document.addEventListener('emptied', onEmptied, true);

  /* "play" does not leave a shadow root, so a player that keeps its <video>
   * in one (Reddit's shreddit-player) is never heard from the document. The
   * pack names those players; their shadow roots get the same listener, and
   * a video that started before its root was reached, and not by a click,
   * is paused on the next scan. */
  var VIDEO_HOSTS = (site && site.videoHosts) || '';
  function watchShadowVideos() {
    if (!VIDEO_HOSTS || !state || !state.enabled || !state.presets.noAutoplay) return;
    document.querySelectorAll(VIDEO_HOSTS).forEach(function (host) {
      var root = host.shadowRoot;
      if (!root) return;
      if (!root.__bfxPlay) {
        root.__bfxPlay = true;
        root.addEventListener('play', onPlay, true);
        root.addEventListener('emptied', onEmptied, true);
        root.querySelectorAll('video').forEach(function (v) {
          if (!v.paused && !v.__bfxStarted && !startedByPerson(v)) v.pause();
        });
      }
    });
  }

  /* Walk up from `el` until just below `stop`, at most `max` levels. */
  function climbTo(el, stop, max) {
    var node = el;
    var depth = 0;
    while (node && node.parentElement && node.parentElement !== stop && depth < (max || 12)) {
      node = node.parentElement;
      depth++;
    }
    return node;
  }

  /* The largest box around `mark`, below `stop`, that holds nothing matching
   * `others` besides what is inside the mark's own box: one block of a
   * column whose blocks have no hooks of their own (X's right column,
   * LinkedIn's rails). Null when the climb reaches `stop`, so a lone block
   * never takes the whole column with it. */
  function blockOf(mark, others, stop) {
    var node = mark;
    while (node.parentElement && node.parentElement !== stop) {
      var found = node.parentElement.querySelectorAll(others);
      for (var i = 0; i < found.length; i++) {
        if (!node.contains(found[i])) return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  /* "(3) Facebook" in the tab title pulls just as hard as the red dot, and
   * does so from a tab in the background, whose page is hardly looked at. So
   * the title has an observer of its own, on the head: it costs nothing while
   * the page changes, and on a site where the count is all there is to do the
   * page isn't watched at all. */
  var titleObserver = null;
  var watchedHead = null;
  var titleTimer = 0;
  var stripped = -Infinity;
  var TITLE_MS = 100;

  function stripTitleCount() {
    titleTimer = 0;
    var clean = document.title.replace(/^\(\d+\+?\)\s*/, '');
    if (clean === document.title) return;
    stripped = performance.now();
    document.title = clean;
    if (titleObserver) titleObserver.takeRecords();   // our own change
  }

  function onHead() {
    /* The head comes after the first script does. */
    if (document.head && document.head !== watchedHead) {
      watchedHead = document.head;
      titleObserver.observe(watchedHead, { childList: true, subtree: true, characterData: true });
    }
    /* A page that answers each change by setting its title again would go
     * round for ever: a moment between two. */
    if (titleTimer) return;
    var wait = stripped + TITLE_MS - performance.now();
    if (wait > 0) titleTimer = setTimeout(stripTitleCount, wait);
    else stripTitleCount();
  }

  function watchTitle(on) {
    if (on === !!titleObserver) return;
    if (!on) {
      titleObserver.disconnect();
      titleObserver = watchedHead = null;
      clearTimeout(titleTimer);
      titleTimer = 0;
      return;
    }
    titleObserver = new MutationObserver(onHead);
    titleObserver.observe(document.documentElement, { childList: true });
    onHead();
  }

  /* ----------------------------------------------------------- ad labels -- */

  /* Words sites print as an ad's label, matched against the label's whole
   * visible text: a Page called "Publicidad Creativa MX" or a group called
   * "Реклама и объявления Москва" starts with one and is no ad. The forms a
   * word takes to agree with what it labels are spelled out. Facebook's
   * "Sponsored" in Czech, Slovak, Romanian, Canadian French, Filipino,
   * Hungarian, Greek, Hebrew, Arabic, Hindi, Thai and Chinese follows the
   * rest. */
  var AD_WORD = /^(sponsored|sponsrad|gesponsert|gesponsord|patrocinad[oa]|publicidad|publicidade|sponsoris[ée]e?|sponsorizzat[oa]|sponsorowane|sponsorlu|bersponsor|được tài trợ|реклама|广告|廣告|広告|إعلان|sponzorováno|sponzorované|sponsorizat|commandité|may sponsor|hirdetés|χορηγούμενη|ממומן|مُموَّل|प्रायोजित|ได้รับการสนับสนุน|赞助内容|贊助)$/i;
  /* Branded content: "Paid partnership", alone or with its brand. */
  var PARTNER_WORD = /^paid (partnership|promotion)( with .+)?$/i;

  /* Short labels, matched whole as well. */
  var AD_LABEL = /^(ad|sponsored|quảng cáo|được tài trợ|publicidad|anuncio|patrocinado|anúncio|publicité|sponsorisé|anzeige|gesponsert|annuncio|sponsorizzato|iklan|bersponsor|реклама|广告|廣告|広告|إعلان)$/i;

  /* Facebook breaks the word "Sponsored" into shuffled spans and pads it with
   * decoy letters that CSS hides, so the raw text reads like "SpSonsoreedd".
   * This prefilter is loose on purpose; visibleText() then makes the call. */
  var FUZZY = /s.{0,3}p.{0,3}o.{0,3}n.{0,3}s.{0,3}o.{0,3}r/i;
  /* Just as loose: raw text that starts like one of the words above. */
  var AD_START = /^(sponsored|sponsrad|gesponsert|gesponsord|patrocinad|publicidad|sponsoris|sponsorizzat|sponsorowane|sponsorlu|bersponsor|được tài trợ|реклама|广告|廣告|広告|إعلان|sponzorováno|sponzorované|sponsorizat|commandité|may sponsor|hirdetés|χορηγούμενη|ממומן|مُموَّل|प्रायोजित|ได้รับการสนับสนุน|赞助内容|贊助|paid (partnership|promotion))/i;

  /* A dot or bullet the label shares its element with is not part of it. */
  var EDGE_DOTS = /^[\s·•]+|[\s·•]+$/g;

  var INVISIBLE_CHARS = /[​-‍⁠﻿]/g;

  function looksSponsored(el) {
    var raw = (el.textContent || '').replace(INVISIBLE_CHARS, '').trim();
    if (!raw || raw.length > 40) return false;
    if (!FUZZY.test(raw) && !AD_START.test(raw) && !AD_LABEL.test(raw)) return false;
    var shown = visibleText(el, 40).replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ').replace(EDGE_DOTS, '');
    return AD_WORD.test(shown) || AD_LABEL.test(shown) || PARTNER_WORD.test(shown);
  }

  /* The text an element is labelled by, or null while a referenced element
   * is missing or empty: sites fill them in a frame or two later. */
  function referencedText(el) {
    var ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/);
    var out = '';
    for (var i = 0; i < ids.length; i++) {
      if (!ids[i]) continue;
      var target = document.getElementById(ids[i]);
      if (!target) return null;
      out += target.textContent;
    }
    out = out.replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ').trim();
    return out || null;
  }

  /* From an ad label, find the card it belongs to.
   *
   * Climbing too far hides a whole tray or grid, so the walk stops at the
   * first ancestor that is card-sized and sits among siblings — that shape
   * is what a list or grid item looks like — and bails out on anything that
   * is obviously a whole surface, or that holds more than one post (the
   * site's `cardStop`, else its post selector). */
  function cardFor(label) {
    var node = label;
    var best = null;
    var viewportH = window.innerHeight || 800;
    var stop = site.cardStop || UNITS;
    for (var depth = 0; depth < 12 && node.parentElement; depth++) {
      node = node.parentElement;
      if (node === document.body || node === document.documentElement) break;
      var role = node.getAttribute('role');
      if (role === 'feed' || role === 'main' || role === 'banner' ||
          role === 'complementary' || role === 'navigation') break;
      if (node.querySelectorAll(stop).length > 1) break;
      var r = node.getBoundingClientRect();
      if (r.height > viewportH * 0.85) break;
      best = node;
      if (r.height >= 90 && node.parentElement &&
          node.parentElement.childElementCount >= 3) break;
    }
    return best;
  }

  /* Judge a label once per settings generation. Labels that are still empty
   * are not stamped: sites often fill the text in a frame later. */
  function firstLook(el, mark) {
    if (el[mark] === generation) return false;
    if (!(el.textContent || '').trim()) return false;
    el[mark] = generation;
    return true;
  }

  /* --------------------------------------------------------- heuristics -- */

  /* Shared by every site; a pack adds its own (site.heuristics). */
  var CORE = {
    /* Section headers and "why am I seeing this" strings that identify a whole
     * class of unit. Matched against the unit's header only. */
    feedText: function (unit, rule, ctx) {
      var head = ctx.head();
      return phrasesOf(rule).some(function (p) {
        return head.indexOf(p) !== -1;
      });
    }
  };

  function heuristic(kind) {
    return (site.heuristics && site.heuristics[kind]) || CORE[kind] || null;
  }

  /* Everything a site's rule pack may use. Pack heuristics are called as
   * fn(unit, rule.js, ctx, api), its global rules as fn(api). */
  var api = {
    HIDDEN: HIDDEN,
    hide: hide,
    state: function () { return state; },
    generation: function () { return generation; },
    units: function () { return UNITS; },
    firstLook: firstLook,
    isVisible: isVisible,
    visibleText: visibleText,
    readableText: readableText,
    headText: headText,
    looksSponsored: looksSponsored,
    referencedText: referencedText,
    cardFor: cardFor,
    climbTo: climbTo,
    blockOf: blockOf,
    feedText: function (unit, rule, ctx) { return CORE.feedText(unit, rule, ctx); },
    AD_WORD: AD_WORD,
    AD_LABEL: AD_LABEL,
    INVISIBLE_CHARS: INVISIBLE_CHARS
  };

  /* Global rules work on a container other than a feed unit, so they are
   * not part of the per-unit loop — but they still need the observer
   * running. Keyed by preset id. */
  function globalIds() {
    return Object.keys(site.globals || {});
  }

  function runGlobalHeuristics(s) {
    globalIds().forEach(function (id) {
      if (!onHere(s, id)) return;
      try {
        site.globals[id](api);
      } catch (e) { /* one bad rule must not stop the others */ }
    });
  }

  /* How much of a post a /regex/ term reads. A pattern's work can grow with
   * a power of the text's length (.*a.*b over a post with its comments
   * open), and the scan can't be stopped once it runs; a plain word reads
   * all of it. */
  var REGEX_TEXT_MAX = 1000;

  /* STORE.slowPattern reads a pattern's shape, which is no proof. One that
   * still takes this long over a single post is a plain word for the rest of
   * the page's life, so it costs one post's wait, not one on every post. */
  var REGEX_MS = 100;
  var tooSlow = {};        // the source of each pattern that took that long

  /* The term that matched, or null. */
  function matchKeyword(unit, ctx) {
    var raw = ctx.text();
    if (!raw) return null;
    raw = raw.normalize('NFC');
    var text = STORE.plainForm(raw);
    var folded = null;     // made only when a word typed without accents asks
    var head = raw.length > REGEX_TEXT_MAX ? raw.slice(0, REGEX_TEXT_MAX) : raw;
    for (var i = 0; i < keywords.length; i++) {
      var term = keywords[i];
      var hit;
      if (term.re) {
        var started = Date.now();
        hit = term.re.test(head);
        if (Date.now() - started > REGEX_MS) {
          tooSlow[term.source] = true;
          keywords[i] = { text: STORE.plainForm(term.source), whole: false, blind: false, source: term.source };
        }
      } else if (term.blind) {
        if (folded === null) folded = STORE.fold(text);
        hit = STORE.wordIn(term, folded);
      } else {
        hit = STORE.wordIn(term, text);
      }
      if (hit) return term.source;
    }
    return null;
  }

  /* Accepts plain words, "whole words" or /regex/flags. A pattern that
   * could freeze the tab (STORE.slowPattern) is a plain word, as one that
   * isn't valid is: the popup and an import keep only its text, and one
   * saved before they did lands here. */
  function compileKeywords(terms) {
    return (terms || []).map(function (raw) {
      var t = String(raw).trim();
      if (!t) return null;
      var m = /^\/(.+)\/([gimsuy]*)$/.exec(t);
      if (m && !STORE.slowPattern(m[1]) && !tooSlow[t]) {
        try {
          // No g or y: both make test() stateful between posts.
          return { re: new RegExp(m[1], m[2].replace(/[gy]/g, '')), source: t };
        } catch (e) { /* not a valid regex: treat it as a plain word */ }
      }
      return STORE.word(t);
    }).filter(Boolean);
  }

  /* -------------------------------------------------------------- scan -- */

  /* Per-unit work shared between heuristics, computed only if one asks. A
   * heuristic that is missing information (a label not filled in yet) marks
   * the unit unsure, and it is looked at again on a later frame. */
  function unitContext(unit) {
    var head = null;
    var text = null;
    var unsure = false;
    return {
      head: function () {
        if (head === null) head = headText(unit, 300);
        return head;
      },
      text: function () {
        if (text === null) {
          var words = wordsOf(unit);
          text = readableText(unit) + (words ? '\n' + words : '');
        }
        return text;
      },
      unsure: function () { unsure = true; },
      isUnsure: function () { return unsure; }
    };
  }

  /* How many frames a unit may stay unsure before its verdict stands, each
   * time the settings change. */
  var MAX_TRIES = 40;

  function tried(unit) {
    if (unit.__bfxTriesGen !== generation) {
      unit.__bfxTriesGen = generation;
      unit.__bfxTries = 0;
    }
    return ++unit.__bfxTries;
  }

  /* Elements that changed since the last scan. Sites render a post in
   * pieces and empty posts that scroll away, then refill them, so a verdict
   * only holds until the post's content changes. */
  var dirty = new Set();
  /* A label attached to an existing element changes no text, so these are
   * looked at again regardless. */
  var relabelled = new Set();

  function onMutations(records) {
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (r.type === 'attributes') relabelled.add(r.target);
      /* Text filled into a node that was already there ("Promoted" put
       * into a post's empty time slot) changes no children; it belongs to
       * the element holding it. */
      else if (r.type === 'characterData') { if (r.target.parentElement) dirty.add(r.target.parentElement); }
      else dirty.add(r.target);
    }
    soon();
  }

  /* A page that never stops changing (a video's progress, a live chat) was
   * scanned every frame, each scan with document-wide queries. After BUSY
   * scans each followed by a change within QUIET_MS, its changes wait until
   * SETTLE_MS after the last scan. A page that pauses for longer still has
   * its changes looked at on the next frame, and a settings change or a new
   * page never waits. */
  var QUIET_MS = 40;
  var SETTLE_MS = 100;
  var BUSY = 3;
  var lastScan = -Infinity;
  var busy = 0;
  var held = 0;

  function soon() {
    if (pending || held) return;
    var now = performance.now();
    if (now - lastScan > QUIET_MS) busy = 0;
    if (busy < BUSY) {
      schedule();
      return;
    }
    held = setTimeout(function () {
      held = 0;
      schedule();
    }, Math.max(0, lastScan + SETTLE_MS - now));
  }

  /* A feed renders thousands of changes a frame, most of them inside a
   * handful of posts, so the post an element belongs to is remembered on the
   * element, and each changed post's text is measured once per frame rather
   * than once per change. */
  function unitOf(el) {
    if (el.__bfxUnit !== undefined) return el.__bfxUnit;
    var unit = el.closest(UNITS);
    /* A detached element has no post yet; it may be put into one later. */
    if (el.isConnected) el.__bfxUnit = unit;
    return unit;
  }

  function invalidateChanged() {
    var changed = new Set();
    dirty.forEach(function (t) {
      var unit = t.nodeType === 1 && unitOf(t);
      if (unit && unit.__bfxGen === generation) changed.add(unit);
    });
    dirty.clear();
    changed.forEach(function (unit) {
      if (unit.__bfxLen !== sizeOf(unit)) unit.__bfxGen = 0;
    });
    relabelled.forEach(function (t) {
      var unit = unitOf(t);
      if (unit) unit.__bfxGen = 0;
    });
    relabelled.clear();
  }

  function skipUnit(unit) {
    /* Units can nest. Once the outer one is hidden or clicked open, the
     * inner ones belong to it. */
    return !!(unit.closest(HIDDEN + ', [' + REVEALED + ']') ||
      /* A post opened in a dialog is one you asked to see. */
      unit.closest('[role="dialog"]') ||
      (site.skip && site.skip(unit)));
  }

  function scan() {
    pending = false;
    lastScan = performance.now();
    busy++;
    if (!state || !state.enabled) {
      dirty.clear();
      relabelled.clear();
      return;
    }

    if (jsRules.length || keywords.length) {
      invalidateChanged();
      var units = document.querySelectorAll(UNITS);
      for (var i = 0; i < units.length; i++) {
        var unit = units[i];
        if (unit.__bfxGen === generation) continue;   // already judged this unit
        if (skipUnit(unit)) {
          unit.__bfxGen = generation;
          continue;
        }
        /* An empty shell: a post not rendered yet, or one scrolled away. */
        var len = sizeOf(unit);
        if (!len) continue;

        var ctx = unitContext(unit);

        var hidden = false;
        for (var j = 0; j < jsRules.length; j++) {
          var rule = jsRules[j];
          var fn = heuristic(rule.js.kind);
          if (!fn) continue;
          try {
            if (fn(unit, rule.js, ctx, api)) {
              hide(unit, rule.id, SILENT[rule.id] ? null : rule.label);
              hidden = true;
              break;
            }
          } catch (e) { /* one bad rule must not stop the others */ }
        }
        if (!hidden && keywords.length) {
          /* The "show" bar is in the page, where the site's scripts can
           * read it, so it never says which word. */
          if (matchKeyword(unit, ctx)) {
            hide(unit, 'keyword', 'Blocked word');
            hidden = true;
          }
        }
        if (!hidden && ctx.isUnsure() && tried(unit) < MAX_TRIES) {
          continue;
        }
        unit.__bfxGen = generation;
        unit.__bfxLen = len;
      }
    } else {
      dirty.clear();
      relabelled.clear();
    }

    runGlobalHeuristics(state);
    styleShadowRoots();
    watchShadowVideos();
    reassert();
    ensureStyle();
  }

  /* If the page ever drops the stylesheet (a head rebuild on navigation),
   * every CSS rule would stop at once; put it back. (Picked rules are out of
   * its reach.) */
  var css = '';
  function ensureStyle() {
    if (!document.getElementById(STYLE_ID)) styleEl().textContent = css;
  }

  /* A tab in the background gets no animation frames: there a timer does the
   * scan instead. Soon at first, as a page opened behind another has to
   * settle before it is seen, then after twice as long each time: a page that
   * never stops changing was searched four times a second all day, for
   * nobody. Shown again, it is caught up on the next frame, before it is
   * drawn. */
  var HIDDEN_MS = 250;
  var HIDDEN_MAX_MS = 60000;
  var hiddenWait = HIDDEN_MS;
  var frame = 0;
  var timer = 0;

  function schedule() {
    if (pending) return;
    pending = true;
    nextTurn();
  }

  function nextTurn() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    if (document.hidden) {
      timer = setTimeout(scan, hiddenWait);
      hiddenWait = Math.min(hiddenWait * 2, HIDDEN_MAX_MS);
    } else {
      frame = requestAnimationFrame(scan);
    }
  }

  /* A scan asked for, and soon, however long the wait has grown. */
  function scheduleSoon() {
    hiddenWait = HIDDEN_MS;
    if (pending) nextTurn();
    else schedule();
  }

  /* A frame asked for before the tab went behind doesn't come there, and a
   * timer set there may be a minute off when the tab is shown. */
  document.addEventListener('visibilitychange', function () {
    hiddenWait = HIDDEN_MS;
    if (pending) nextTurn();
  });

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-labelledby']
    });
  }

  function needsObserver(s) {
    if (!s.enabled) return false;
    if (jsRules.length || keywords.length || hasShadowRules()) return true;
    if (VIDEO_HOSTS && s.presets.noAutoplay) return true;
    return globalIds().some(function (id) { return onHere(s, id); });
  }

  /* ------------------------------------------------------------- stats -- */

  /* What each active rule matches on this page, for the popup. A rule that
   * matches nothing where you can still see its target is the usual sign that
   * the site changed underneath it. Effect-only rules (style, no css or js)
   * have nothing to count and are left out. */
  /* The popup's "3 here" should count things a person would have seen: not
   * the empty slots a site keeps on every post for content it may load later
   * (Reddit has one per post), not the divider line that goes with a hidden
   * post, and not a match inside another match of the same rule. */
  /* Something that draws: text, a picture or video, or a control. Custom
   * elements may draw everything inside shadow roots, so look there too; a
   * shadow root holding only wrappers and a <slot> (Reddit's loaders) is
   * still empty. */
  var DRAWS = 'img, video, iframe, svg, canvas, picture, input, textarea, select, button';
  var some = function (list, fn) { return Array.prototype.some.call(list, fn); };
  function shadowDraws(root, depth) {
    if (root.querySelector(DRAWS)) return true;
    return some(root.querySelectorAll('*'), function (c) {
      if (c.localName === 'style' || c.localName === 'script') return false;
      if (some(c.childNodes, function (t) { return t.nodeType === 3 && t.nodeValue.trim(); })) return true;
      return depth < 2 && !!c.shadowRoot && shadowDraws(c.shadowRoot, depth + 1);
    });
  }
  function hasContent(el) {
    if (el.matches(DRAWS) || el.querySelector(DRAWS) || (el.textContent || '').trim()) return true;
    if (el.shadowRoot && shadowDraws(el.shadowRoot, 0)) return true;
    return some(el.querySelectorAll('*'), function (c) { return !!c.shadowRoot && shadowDraws(c.shadowRoot, 1); });
  }

  function countSeen(seen) {
    var n = 0;
    seen.forEach(function (el) {
      if (el.localName === 'hr' || !hasContent(el)) return;
      for (var p = el.parentElement; p; p = p.parentElement) {
        if (seen.has(p)) return;
      }
      n++;
    });
    return n;
  }

  function stats() {
    var out = { site: site ? site.id : null, presets: {}, custom: {}, keyword: 0 };
    if (!state || !state.enabled) return out;

    var tagged = {};
    document.querySelectorAll(HIDDEN).forEach(function (el) {
      var why = el.getAttribute(BY);
      (tagged[why] = tagged[why] || []).push(el);
    });

    site.presets.forEach(function (rule) {
      if (!onHere(state, rule.id) || rule.behavior) return;
      if (!rule.css && !rule.js && !(site.globals && site.globals[rule.id])) return;
      var seen = new Set(tagged[rule.id] || []);
      var broken = [];
      (rule.css || []).forEach(function (sel) {
        try {
          document.querySelectorAll(sel).forEach(function (el) { seen.add(el); });
        } catch (e) {
          broken.push(sel);
        }
      });
      out.presets[rule.id] = { count: countSeen(seen), broken: broken };
    });

    var path = location.pathname;
    state.custom.forEach(function (rule) {
      if (rule.enabled === false) return;
      if (rule.scope === 'path' && rule.path !== path) {
        out.custom[rule.id] = { offPage: true };
        return;
      }
      if (!STORE.validSelector(rule.selector)) {
        out.custom[rule.id] = { count: 0, broken: [rule.selector] };
        return;
      }
      out.custom[rule.id] = { count: document.querySelectorAll(rule.selector).length, broken: [] };
    });

    out.keyword = (tagged.keyword || []).length;
    return out;
  }

  /* ------------------------------------------------------------ routes -- */

  /* Pages a site's rules block outright rather than trim (Facebook's reels,
   * for one): the path to send the tab to instead, or null. Takes the full
   * settings and picks the site from the location. */
  function redirectFor(full, loc) {
    var pack = SITES.get(SITES.forHost(loc.hostname));
    if (!full || !pack || !pack.redirect) return null;
    var s = STORE.view(full, pack.id);
    return s.enabled ? pack.redirect(s, loc) : null;
  }

  /* What the site's rules read from the address (site.pageKey), as of the
   * last full look at the page. */
  var pageKey = '';

  function keyOfPage() {
    return site.pageKey ? String(site.pageKey(state)) : '';
  }

  /* A new address in the same tab: every supported site is a single-page
   * app. The posts of a new page are new elements, judged as they come, so
   * only what reads the address is redone: picked rules kept to one page,
   * and, when the pack's key for the page changes, every verdict. Opening
   * and closing a post neither shows what was hidden nor reads every post
   * again. */
  function route() {
    if (!site || !state) return;
    if (keyOfPage() !== pageKey) judge();
    else applyPicked(pickedCss(state));
  }

  /* --------------------------------------------------------------- api -- */

  var PARTS = ['enabled', 'presets', 'amounts', 'custom', 'keywords', 'placeholders'];

  /* `next` is the full settings; the page runs on its own site's view, and
   * redoes only what changed in it. A switch flipped for another site
   * changes nothing here; a picked rule only its sheet; a word only the
   * posts that words hid, and a look at the rest for the new word. */
  function apply(next) {
    if (!site) return;
    var view = STORE.view(next, site.id);
    var was = state;
    state = view;
    var changed = was ? PARTS.filter(function (k) { return JSON.stringify(was[k]) !== JSON.stringify(view[k]); }) : PARTS;
    if (!changed.some(function (k) { return k !== 'custom' && k !== 'keywords'; })) {
      if (changed.indexOf('custom') !== -1) applyPicked(pickedCss(state));
      if (changed.indexOf('keywords') !== -1) judgeWords();
      return;
    }
    judge();
  }

  function judgeWords() {
    keywords = state.enabled && state.keywords.enabled ? compileKeywords(state.keywords.terms) : [];
    document.querySelectorAll('[' + BY + '="keyword"]').forEach(unhide);
    generation++;
    observe();
  }

  /* Everything again, from the settings in `state`. */
  function judge() {
    pageKey = keyOfPage();
    offHere = {};
    (site.leaveOut ? site.leaveOut(state) || [] : []).forEach(function (id) { offHere[id] = true; });
    generation++;

    jsRules = state.enabled
      ? site.presets.filter(function (r) { return r.js && onHere(state, r.id) && heuristic(r.js.kind); })
      : [];
    keywords = state.enabled && state.keywords.enabled ? compileKeywords(state.keywords.terms) : [];

    css = buildCss(state);
    styleEl().textContent = css;
    applyPicked(pickedCss(state));
    shadowCss = collectShadow(state);
    styleShadowRoots();
    watchShadowVideos();

    /* Anything hidden by a rule that is now off must come back. Cheap, and it
     * means toggling a switch is instantly visible instead of needing F5. */
    unhideAll();
    watchTitle(!!(site.titleCount && state.enabled && onHere(state, site.titleCount)));
    observe();
  }

  function observe() {
    if (needsObserver(state)) {
      startObserver();
      scheduleSoon();
    } else if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function refresh() {
    if (site && state) judge();
  }

  root.BFX_ENGINE = {
    site: site,
    apply: apply,
    refresh: refresh,
    route: route,
    scan: schedule,
    stats: stats,
    redirectFor: redirectFor,
    hiddenCount: function () {
      return document.querySelectorAll(HIDDEN).length;
    }
  };
})(typeof self !== 'undefined' ? self : this);
