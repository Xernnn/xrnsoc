/* Smoke test: runs the real content scripts against a mock Facebook DOM.
 *
 * jsdom is not Chrome — notably its :has() support is thinner — so selector
 * syntax failures are reported, not asserted, and the heuristics are what we
 * actually pin down here. Run with `npm test`.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.join(__dirname, '..');
let failures = 0;
let checks = 0;

function ok(label, condition, detail) {
  checks++;
  if (condition) {
    console.log('  ✓ ' + label);
  } else {
    failures++;
    console.log('  ✗ ' + label + (detail ? '  — ' + detail : ''));
  }
}

const PAGE = `<!doctype html><html><head><title>(3) Facebook</title></head><body>
  <div role="banner">
    <div role="navigation">
      <a aria-label="Home" href="/"></a>
      <a aria-label="Marketplace" href="/marketplace/"></a>
    </div>
    <div aria-label="Notifications" role="button"><span>7</span></div>
    <div aria-label="Messenger" role="button"></div>
  </div>
  <div role="main">
    <div data-pagelet="Stories">stories tray</div>
    <div data-pagelet="ProfileComposer">What's on your mind?</div>
    <div role="feed">
      <div data-pagelet="FeedUnit_0" role="article" id="u-ad" data-h="300">
        <span dir="auto">Sponsored</span>
        <a href="/ads/about/?entry_product=ad_preferences">Why am I seeing this ad?</a>
        <div aria-label="Like" role="button"></div><div aria-label="Comment" role="button"></div>
      </div>
      <div data-pagelet="FeedUnit_1" role="article" id="u-sug">Suggested for you · Cool Page posted a thing</div>
      <div data-pagelet="FeedUnit_2" role="article" id="u-ok">A friend posted a photo of a cat</div>
      <div data-pagelet="FeedUnit_3" role="article" id="u-kw">Buy CRYPTO now, huge giveaway</div>
      <div data-pagelet="FeedUnit_4" role="article" id="u-pymk">People you may know</div>
      <div data-pagelet="FeedUnit_5" role="article" id="u-organic" data-h="300">
        <div data-ad-rendering-role="profile_name"><span dir="auto">Dana</span></div>
        <div data-ad-preview="message" data-ad-comet-preview="message" data-ad-rendering-role="story_message">Lovely day at the lake</div>
        <div data-ad-rendering-role="like_button" aria-label="Like" role="button"></div>
      </div>
      <div data-pagelet="FeedUnit_7" role="article" id="u-ad3" data-h="300">
        <span dir="auto">Sp<span style="display:none">qq</span>onso<span style="display:none">x</span>red</span>
        <div>Buy our thing</div>
      </div>
      <div data-pagelet="FeedUnit_8" role="article" id="u-act">
        <h4>Bob commented on this.</h4>
        <div data-ad-preview="message">Original post from a page</div>
      </div>
      <div data-pagelet="FeedUnit_9" role="article" id="u-body">
        <h4>Carl</h4>
        <div data-ad-preview="message">My aunt commented on this, People you may know where she lives</div>
        <div id="bar"><div><div aria-label="Like" role="button"></div></div><div><div aria-label="Comment" role="button"></div></div></div>
        <div id="comments">
          <div role="article" id="u-comment" aria-label="Comment by Fay">Fay replied to a comment above
            <div id="comment-actions"><span aria-label="Like" role="button"></span><span>Reply</span></div>
          </div>
        </div>
      </div>
      <div data-pagelet="FeedUnit_10" role="article" id="u-vi">
        <span dir="auto">Gợi ý cho bạn</span> · Trang ABC đã đăng
      </div>
      <div data-pagelet="FeedUnit_11" role="article" id="u-reel-link">
        <h4>Gina</h4><a id="reel-link" href="/reel/123456/">watch my reel</a>
      </div>
      <div data-pagelet="FeedUnit_6" role="article" id="u-pp" data-h="300">
        Paid partnership with Brand · a creator posted
      </div>
    </div>
    <div id="tray" data-h="220">
      <div id="story-1" data-h="200"><span dir="auto">Story A</span></div>
      <div id="story-2" data-h="200">
        <span dir="auto">Sp<span style="display:none">qq</span>onsored</span>
      </div>
      <div id="story-3" data-h="200"><span dir="auto">Story C</span></div>
    </div>
    <div id="mp-grid" data-h="600">
      <div id="mp-1" data-h="250">
        <span dir="auto">Sponsored</span><a href="/marketplace/item/1">Cheap thing</a>
      </div>
      <div id="mp-2" data-h="250"><a href="/marketplace/item/2">Normal thing</a></div>
      <div id="mp-3" data-h="250"><a href="/marketplace/item/3">Another thing</a></div>
    </div>
  </div>
  <div role="complementary">
    <div id="side-section">
      <div><span><h3>Sponsored</h3></span></div>
      <div id="side-ad">an advert</div>
    </div>
  </div>
</body></html>`;

/* Each window's background page, as far as its content scripts can tell:
 * the stylesheets they asked it to inject into the tab, the way
 * chrome.scripting.insertCSS does, outside the page. */
const backgrounds = new WeakMap();

/* A window running the real content scripts (except main.js) over `html`.
 * `quiet` keeps jsdom from printing the stylesheets it cannot parse. */
function boot(html, url, { quiet = false } = {}) {
  const { window } = new JSDOM(html, {
    url: url || 'https://www.facebook.com/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
    virtualConsole: new VirtualConsole().sendTo(console, { omitJSDOMErrors: quiet })
  });

  /* jsdom has no layout: give everything a plausible box so visibility checks
   * behave like a real browser. */
  window.Element.prototype.getBoundingClientRect = function () {
    const width = Math.max(8, Math.min(600, (this.textContent || '').trim().length * 8));
    const height = Number(this.getAttribute('data-h')) || 24;
    return { top: 10, left: 10, width, height, right: 10 + width, bottom: 10 + height, x: 10, y: 10 };
  };

  const storage = {};
  const background = { sheets: [] };
  backgrounds.set(window, background);
  window.chrome = {
    storage: {
      local: {
        get: (key, cb) => cb({ [key]: storage[key] }),
        set: (obj, cb) => { Object.assign(storage, obj); (cb || (() => {}))(); }
      },
      onChanged: { addListener: () => {} }
    },
    runtime: {
      onMessage: { addListener: () => {} },
      lastError: null,
      sendMessage: (msg, cb) => {
        if (msg && msg.type === 'bfx:css') {
          msg.add.forEach(css => background.sheets.push(css));
          msg.remove.forEach(css => {
            const at = background.sheets.indexOf(css);
            if (at !== -1) background.sheets.splice(at, 1);
          });
        }
        if (cb) setTimeout(() => cb({ ok: true }), 0);
      }
    }
  };

  for (const file of [
    'src/common/sites.js',
    'src/sites/facebook.js',
    'src/sites/reddit.js',
    'src/sites/x.js',
    'src/sites/linkedin.js',
    'src/sites/instagram.js',
    'src/sites/twitch.js',
    'src/sites/tiktok.js',
    'src/sites/pixiv.js',
    'src/sites/mangadex.js',
    'src/common/storage.js',
    'src/content/engine.js',
    'src/content/picker.js'
  ]) {
    window.eval(fs.readFileSync(path.join(root, file), 'utf8'));
  }
  return window;
}

/* Every stylesheet the engine has applied to a page, as one string: the
 * page's own, then each one the background page injected. */
const appliedCss = w => [w.document.getElementById('bfx-style').textContent]
  .concat(backgrounds.get(w).sheets).join('\n');

/* Everything a site's own scripts can read: its markup, every attribute and
 * every <style> in it, open shadow roots included. */
function readable(w) {
  let out = w.document.documentElement.outerHTML;
  w.document.querySelectorAll('*').forEach(el => { if (el.shadowRoot) out += el.shadowRoot.innerHTML; });
  return out;
}

/* The older markup (role="feed", data-pagelet), which Facebook no longer
 * ships but the rules still accept. Today's markup is tested further down. */
const window = boot(PAGE);
const { BFX_STORE, BFX_ENGINE, BFX_PICKER, BFX_SITES } = window;
const BFX_PRESETS = BFX_SITES.get('facebook').presets;

/* --------------------------------------------------------- selectors -- */
console.log('\nselector syntax (jsdom, :has() support is partial)');
const badSelectors = [];
for (const rule of BFX_PRESETS) {
  for (const sel of rule.css || []) {
    try {
      window.document.querySelectorAll(sel);
    } catch (e) {
      badSelectors.push(rule.id + ': ' + sel);
    }
  }
}
if (badSelectors.length) {
  console.log('  ! not parsed by jsdom (verify in Chrome):\n    ' + badSelectors.join('\n    '));
} else {
  console.log('  ✓ all ' + BFX_PRESETS.length + ' preset rules parse');
}

/* ------------------------------------------------------------ styles -- */
console.log('\nstylesheet');
const everything = BFX_STORE.merge({
  enabled: true,
  presets: Object.fromEntries(BFX_PRESETS.map(r => [r.id, true])),
  keywords: { enabled: true, terms: ['crypto', '/give\\s?away/i'] },
  custom: [
    { id: 'c1', selector: 'div[data-pagelet="Stories"]', enabled: true, scope: 'all' },
    { id: 'c2', selector: '#nope', enabled: true, scope: 'path', path: '/groups/' }
  ]
});
BFX_ENGINE.apply(everything);
const css = window.document.getElementById('bfx-style').textContent;
ok('the hidden marker rule is defined', css.includes('[data-bfx-hidden-by]:not(#bfx-z){display:none !important}'));
ok('preset selectors are emitted', css.includes('div[data-pagelet="Stories"]:not(#bfx-z){display:none !important}'));
ok('effect rules keep their own CSS', css.includes('filter: blur(5px)'));
ok('black & white greys the whole page, with no hover exception',
  css.includes('html { filter: grayscale(1) !important; }') && !/:hover[^{]*\{[^}]*grayscale/.test(css));
ok('path-scoped rule stays out on other pages', !appliedCss(window).includes('#nope'), 'path-scoped rule leaked');
ok('each selector is its own rule', css.split('\n').length > BFX_PRESETS.length);

const frame = () => new Promise(r => setTimeout(r, 60));

/* An event as the person's own input arrives: trusted. dispatchEvent() is
 * what a page's script can do, and jsdom marks it untrusted, as browsers
 * do; this goes through jsdom's own dispatch with the mark set. */
const jsdomUtils = require('jsdom/lib/jsdom/living/generated/utils.js');
function userEvent(target, event) {
  const impl = jsdomUtils.implForWrapper(event);
  impl.isTrusted = true;
  return jsdomUtils.implForWrapper(target)._dispatch(impl);
}

(async function main() {
/* -------------------------------------------------------- heuristics -- */
console.log('\nheuristics');
const $ = id => window.document.getElementById(id);
const hiddenBy = id => $(id) && $(id).getAttribute('data-bfx-hidden-by');

BFX_ENGINE.apply(everything);
await frame();
ok('ad post is hidden', hiddenBy('u-ad') === 'sponsored', 'got ' + hiddenBy('u-ad'));
ok('suggested post is hidden', hiddenBy('u-sug') === 'suggested', 'got ' + hiddenBy('u-sug'));
ok('"people you may know" is hidden', hiddenBy('u-pymk') === 'pymk', 'got ' + hiddenBy('u-pymk'));
ok('keyword post is hidden', hiddenBy('u-kw') === 'keyword', 'got ' + hiddenBy('u-kw'));
ok('an ordinary post survives', !$('u-ok').hasAttribute('data-bfx-hidden-by'));
ok('unread badge is hidden', $('u-ad') && window.document.querySelector('[aria-label="Notifications"] span').hasAttribute('data-bfx-hidden-by'));
ok('tab title count is stripped', window.document.title === 'Facebook', window.document.title);
ok('sidebar ad block is hidden', $('side-ad').closest('[data-bfx-hidden-by]') !== null);

/* ---------------------------------------------------------------- ads -- */
console.log('\nads');
ok('ad with an explainer link is hidden by CSS alone, before any script runs',
  Array.from(window.document.querySelectorAll('div[data-pagelet^="FeedUnit"]:has(a[href*="/ads/about"])'))
    .some(el => el.id === 'u-ad'));
ok('ad with only a decoy-padded label is caught', hiddenBy('u-ad3') === 'sponsored', 'got ' + hiddenBy('u-ad3'));
ok('ordinary post with data-ad-* markup survives (Facebook renders it on every post)',
  !$('u-organic').hasAttribute('data-bfx-hidden-by'), 'hidden by ' + hiddenBy('u-organic'));
ok('the ad rule never keys on data-ad-* markup (it is on every post)',
  BFX_PRESETS.find(r => r.id === 'sponsored').css.every(sel => !/data-ad-/.test(sel)));
ok('paid partnership post is caught', hiddenBy('u-pp') === 'paidPartnership', 'got ' + hiddenBy('u-pp'));
ok('sponsored story is hidden', hiddenBy('story-2') === 'adSweep', 'got ' + hiddenBy('story-2'));
ok('the rest of the story tray survives',
  !$('story-1').hasAttribute('data-bfx-hidden-by') && !$('tray').hasAttribute('data-bfx-hidden-by'));
ok('sponsored marketplace tile is hidden', hiddenBy('mp-1') === 'adSweep', 'got ' + hiddenBy('mp-1'));
ok('the marketplace grid itself survives',
  !$('mp-grid').hasAttribute('data-bfx-hidden-by') && !$('mp-2').hasAttribute('data-bfx-hidden-by'));

/* With the feed rule off, the sweep is allowed into the feed instead. */
const sweepOnly = BFX_STORE.merge({
  enabled: true,
  presets: Object.assign(Object.fromEntries(BFX_PRESETS.map(r => [r.id, false])), { adSweep: true }),
  keywords: { enabled: false, terms: [] }
});
BFX_ENGINE.apply(sweepOnly);
await frame();
ok('sweep covers feed ads when the feed rule is off', hiddenBy('u-ad') === 'adSweep', 'got ' + hiddenBy('u-ad'));
ok('sweep leaves ordinary posts alone', !$('u-ok').hasAttribute('data-bfx-hidden-by'));

/* ----------------------------------------------------------- toggles -- */
console.log('\nturning rules off');
/* Defaults sit underneath stored settings, so "off" has to be explicit —
 * which is exactly what the popup writes when a switch is flipped. */
const off = BFX_STORE.merge({
  enabled: true,
  presets: Object.fromEntries(BFX_PRESETS.map(r => [r.id, false])),
  keywords: { enabled: false, terms: [] }
});
BFX_ENGINE.apply(off);
await frame();
const stuck = Array.from(window.document.querySelectorAll('[data-bfx-hidden-by]'))
  .map(e => (e.id || e.tagName) + ':' + e.getAttribute('data-bfx-hidden-by'));
ok('previously hidden posts come back', stuck.length === 0, 'still hidden: ' + stuck.join(', '));
ok('stylesheet drops the rules', !window.document.getElementById('bfx-style').textContent.includes('Stories'));

/* The badge stripper is not a per-post rule, so it has its own path into the
 * observer: enabling it alone still has to work. */
const badgesOnly = BFX_STORE.merge({
  enabled: true,
  presets: Object.assign(Object.fromEntries(BFX_PRESETS.map(r => [r.id, false])), { badges: true }),
  keywords: { enabled: false, terms: [] }
});
BFX_ENGINE.apply(badgesOnly);
await frame();
window.document.querySelector('[aria-label="Notifications"] span').textContent = '9';
await frame();
ok('badges alone still get stripped',
  window.document.querySelector('[aria-label="Notifications"] span').hasAttribute('data-bfx-hidden-by'));

{
  /* Measuring a badge makes the browser lay out the page. */
  const badge = window.document.querySelector('[aria-label="Notifications"] span');
  let measured = 0;
  badge.getBoundingClientRect = function () { measured++; return window.Element.prototype.getBoundingClientRect.call(this); };
  for (let i = 0; i < 3; i++) {
    window.document.body.appendChild(window.document.createElement('i')).remove();
    await frame();
  }
  delete badge.getBoundingClientRect;
  ok('a badge already hidden is not measured again at every look', measured === 0, measured + ' times');
}

BFX_ENGINE.apply(BFX_STORE.merge({ enabled: false, presets: { stories: true } }));
ok('master switch empties the sheet',
  !window.document.getElementById('bfx-style').textContent.includes('Stories'));

/* ----------------------------------------------------- feed phrases -- */
console.log('\nfeed phrases');
BFX_ENGINE.apply(everything);
await frame();
ok('friend activity in the post header is hidden', hiddenBy('u-act') === 'reactionsOnPosts', 'got ' + hiddenBy('u-act'));
ok('the same phrase inside the post body is not', !$('u-body').hasAttribute('data-bfx-hidden-by'), 'hidden by ' + hiddenBy('u-body'));
ok('comments are not judged as posts of their own', !$('u-comment').hasAttribute('data-bfx-hidden-by'), 'hidden by ' + hiddenBy('u-comment'));
ok('Vietnamese "suggested for you" is hidden', hiddenBy('u-vi') === 'suggested', 'got ' + hiddenBy('u-vi'));
ok('links to reels are hidden by CSS', $('reel-link').matches('a[href^="/reel/"]') &&
  window.document.getElementById('bfx-style').textContent.includes('a[href^="/reel/"]:not(#bfx-z){display:none !important}'));

ok('the Like / Comment row is hidden', hiddenBy('bar') === 'postActions', 'got ' + hiddenBy('bar'));
ok('but not the comments or their own Like buttons',
  !$('comments').closest('[data-bfx-hidden-by]') && !$('comment-actions').hasAttribute('data-bfx-hidden-by'));
BFX_ENGINE.apply(BFX_STORE.merge({
  presets: Object.assign(Object.fromEntries(BFX_PRESETS.map(r => [r.id, false])), { postActions: true })
}));
await frame();
ok('a post whose buttons sit directly in it is not taken for the row',
  !$('u-ad').hasAttribute('data-bfx-hidden-by') && hiddenBy('bar') === 'postActions', 'u-ad hidden by ' + hiddenBy('u-ad'));
BFX_ENGINE.apply(everything);
await frame();

/* -------------------------------------------------------- reel pages -- */
console.log('\nreel pages');
const at = (pathname, hostname = 'www.facebook.com') => ({ pathname, hostname });
const withReels = BFX_STORE.merge(null);
ok('a reel page redirects home', BFX_ENGINE.redirectFor(withReels, at('/reel/123456/')) === '/');
ok('the reels tab redirects home', BFX_ENGINE.redirectFor(withReels, at('/reels/')) === '/');
ok('lookalike paths do not', BFX_ENGINE.redirectFor(withReels, at('/reelsandmore')) === null);
ok('nothing redirects with the Reels rule off',
  BFX_ENGINE.redirectFor(BFX_STORE.merge({ presets: { reels: false } }), at('/reel/1')) === null);
ok('nothing redirects while paused',
  BFX_ENGINE.redirectFor(BFX_STORE.merge({ enabled: false }), at('/reel/1')) === null);
ok('messenger.com is left alone', BFX_ENGINE.redirectFor(withReels, at('/reel/1', 'www.messenger.com')) === null);

/* ------------------------------------------------------- rule health -- */
console.log('\nrule health');
const stats = BFX_ENGINE.stats();
ok('CSS rules report what they match', stats.presets.stories && stats.presets.stories.count >= 1,
  JSON.stringify(stats.presets.stories));
ok('JS rules report what they hid', stats.presets.sponsored && stats.presets.sponsored.count >= 2,
  JSON.stringify(stats.presets.sponsored));
ok('effect-only rules have nothing to count', !('grayscale' in stats.presets));
ok('a rule scoped to another page says so', stats.custom.c2 && stats.custom.c2.offPage === true);
ok('word blocks are counted', stats.keyword >= 1, 'got ' + stats.keyword);
ok('nothing is reported while paused',
  (BFX_ENGINE.apply(BFX_STORE.merge({ enabled: false })), Object.keys(BFX_ENGINE.stats().presets).length === 0));

/* A stored selector that is not a selector must not reach the sheet, where
 * it could close its rule and add CSS of its own. */
BFX_ENGINE.apply(BFX_STORE.merge({
  presets: {},
  custom: [{ id: 'evil', selector: 'x{}body{background:url(https://example.invalid/t)} y', enabled: true, scope: 'all' }]
}));
ok('an invalid custom selector is kept out of the stylesheet', !appliedCss(window).includes('example.invalid'));
ok('and is reported as broken', BFX_ENGINE.stats().custom.evil.broken.length === 1);

/* As the CSS spec says, the selector parser closes whatever a selector leaves
 * open at its end (a comment, a string, a bracket, an escape), so it passes
 * `a/*`. In a stylesheet that comment runs on into the next rule, up to the
 * star-slash a second picked rule hides in a string: `a/*` and
 * `[title="<star-slash>, body{…} x"]` read as `a, body{…}`. jsdom refuses
 * comments in selectors outright, where Chrome and Firefox read them as the
 * spec does, so this window reads them their way. */
console.log('\npicked rules that leave something open');
{
  const w = boot(PAGE);
  const S = w.BFX_STORE;
  const querySelector = w.DocumentFragment.prototype.querySelector;
  w.DocumentFragment.prototype.querySelector = function (sel) {
    return querySelector.call(this, String(sel).replace(/\/\*[\s\S]*?(\*\/|$)/g, ' '));
  };
  const open = ['a/*', 'div /* old', '[title="x', ':is(div', 'div\\', '[title="x\\'];
  ok('a selector that leaves a comment, a string, a bracket or an escape open is refused',
    open.every(sel => !S.validSelector(sel)), 'accepted: ' + open.filter(sel => S.validSelector(sel)).join('  '));
  const closed = ['[title="*/, body{color:red} x"]', '[aria-label="/* no comment */"]', 'a[href^="/x"]',
    ':is(a, b) > p', '#a\\:b', 'div[aria-posinset]:has(h4 a[href="/dana"])'];
  ok('closed ones still pass, quotes, brackets and escapes included',
    closed.every(sel => S.validSelector(sel)), 'refused: ' + closed.filter(sel => !S.validSelector(sel)).join('  '));

  const smuggle = [{ selector: 'a/*' }, { selector: '[title="*/, body{background:url(https://example.invalid/t)} x"]' }];
  const imported = S.fromBackup({ app: 'xrnsoc', version: 2, settings: { sites: { facebook: { custom: smuggle } } } })
    .sites.facebook.custom.map(r => r.selector);
  ok('a backup that splits CSS over two picked rules loses the one that opens a comment',
    imported.length === 1 && imported[0] === smuggle[1].selector, JSON.stringify(imported));
  w.BFX_ENGINE.apply(S.merge({ sites: { facebook: { presets: {},
    custom: smuggle.map((r, i) => Object.assign({ id: 'open' + i, enabled: true, scope: 'all' }, r)) } } }));
  ok('and from settings stored before this check, the comment never reaches the sheet',
    !appliedCss(w).includes('/*'), appliedCss(w).split('\n').filter(l => l.includes('/*')).join('\n'));
}

/* Sharing one sheet, a picked rule the browser could not read took every
 * picked rule after it down, while the popup said those still worked and
 * the bad one matched every div. Even a selector that slips past the check
 * above must only break itself, so each picked rule is a stylesheet of its
 * own (applied by the background page, out of jsdom's sight: what each one
 * does is checked in real browsers). A check that lets everything through
 * shows the rest. */
{
  const w = boot(PAGE, undefined, { quiet: true });
  const S = w.BFX_STORE;
  w.document.body.insertAdjacentHTML('beforeend', '<p id="victim">picked</p>');
  const picked = sels => S.merge({ sites: { facebook: { presets: {},
    custom: sels.map((selector, i) => ({ id: 'p' + i, selector, enabled: true, scope: 'all' })) } } });
  const check = S.validSelector;
  S.validSelector = () => true;
  const broke = [];
  for (const bad of ['div /* old', '[title="x', ':is(div']) {
    w.BFX_ENGINE.apply(picked([bad, '#victim']));
    await frame();
    const sheets = backgrounds.get(w).sheets;
    if (!sheets.includes('#victim:not(#bfx-z){display:none !important}') ||
        sheets.some(css => css.includes(bad) && css.includes('#victim'))) broke.push(bad);
  }
  S.validSelector = check;
  ok('a picked rule the browser cannot read takes no other picked rule down with it', broke.length === 0,
    'the rule after it stopped working behind: ' + broke.join('  '));

  w.BFX_ENGINE.apply(picked([':is(div', '[title="x', '#victim']));
  const health = w.BFX_ENGINE.stats().custom;
  ok('the popup calls it broken instead of "matches every div", and counts the others for real',
    health.p0.count === 0 && health.p0.broken.length === 1 && health.p1.count === 0 && health.p1.broken.length === 1 &&
    health.p2.count === 1 && health.p2.broken.length === 0, JSON.stringify(health));
}

/* Picked rules name the people and things someone hides, and blocked words
 * are theirs too. A site's scripts can read anything in its DOM, so neither
 * may be written there: picked rules go to the background page as sheets of
 * their own, and the "show" bar, the only text left, names no word. */
console.log('\nwhat the page can read');
{
  const w = boot(fs.readFileSync(path.join(__dirname, 'fixtures/feed.html'), 'utf8'));
  const S = w.BFX_STORE;
  const $$ = id => w.document.getElementById(id);
  const author = w.BFX_PICKER.selectorFor($$('u-organic')).selector;
  const settings = on => S.merge({ placeholders: true, keywords: { enabled: true, terms: ['crypto', '/lake\\b/i'] },
    sites: { facebook: { custom: [{ id: 'dana', selector: author, label: 'Posts from Dana Example', enabled: on, scope: 'all' }] } } });
  w.BFX_ENGINE.apply(settings(true));
  await frame();
  const sheets = backgrounds.get(w).sheets;
  ok('a picked author is hidden by a sheet of its own, from the background page',
    sheets.length === 1 && sheets[0].includes('a[href="/dana"]') && sheets[0].endsWith('{display:none !important}'), JSON.stringify(sheets));
  ok('and is nowhere in the page: no stylesheet, no attribute names them', !readable(w).includes('a[href="/dana"]') &&
    !readable(w).includes(':has(h4'), Array.from(w.document.querySelectorAll('style')).map(el => el.textContent).filter(t => /dana/.test(t)).join('\n'));
  ok('posts hidden by blocked words carry no word: not even a pattern', $$('u-kw').getAttribute('data-bfx-hidden-by') === 'keyword' &&
    $$('u-organic').getAttribute('data-bfx-hidden-by') === 'keyword' && !/crypto/i.test(readable(w).replace(/Buy CRYPTO now/g, '')) &&
    !readable(w).includes('/lake'), [$$('u-kw').getAttribute('data-bfx-note'), $$('u-organic').getAttribute('data-bfx-note')].join(' | '));
  w.BFX_PICKER.toast('Hidden \u201cPosts from Dana Example\u201d');
  ok('the toast that confirms a pick keeps its words out of the page\'s reach',
    !!w.document.querySelector('.bfx-toast') && !readable(w).includes('Posts from Dana'), w.document.querySelector('.bfx-toast') && w.document.querySelector('.bfx-toast').outerHTML);
  w.document.querySelector('.bfx-toast').remove();
  w.BFX_PICKER.start();
  userEvent($$('u-organic'), new w.MouseEvent('mousemove', { bubbles: true }));
  ok('so does the picker\'s bar: whose posts, and the rule', !!w.document.querySelector('.bfx-picker-root') &&
    !readable(w).includes('Posts from Dana') && !readable(w).includes(author),
    w.document.querySelector('.bfx-picker-root').outerHTML);
  const said = w.BFX_PICKER.said ? w.BFX_PICKER.said() : {};
  ok('…which the extension still reads', said.name === 'Posts from Dana Example' && said.sel === author, JSON.stringify(said));
  w.BFX_PICKER.stop();
  w.BFX_ENGINE.apply(settings(false));
  await frame();
  ok('turning the rule off takes its sheet back out', backgrounds.get(w).sheets.length === 0, JSON.stringify(backgrounds.get(w).sheets));
  w.BFX_ENGINE.apply(settings(true));
  await frame();
  w.BFX_ENGINE.apply(S.merge({ enabled: false }));
  await frame();
  ok('and so does pausing', backgrounds.get(w).sheets.length === 0, JSON.stringify(backgrounds.get(w).sheets));
}

/* A /regex/ word runs against every post inside the scan, which can't be
 * interrupted: one like /(a+)+$/ froze the tab on a post with a long run of
 * one letter, and /.*a.*zq/ took a second over a long post. */
console.log('\na /regex/ word that could freeze the tab');
{
  const S = BFX_STORE;
  const body = t => t.replace(/^\/|\/[a-z]*$/g, '');
  const slow = ['/(a+)+$/', '/(a|aa)*b/', '/(\\w|\\d)+$/', '/(\\w+\\s?)*$/', '/(.*a){12}/', '/.*.*.*zq/', '/\\d+\\d*x/', '/.*o.*e.*zq/'];
  const missed = slow.filter(t => !S.slowPattern(body(t)));
  ok('nested repeats, repeated choices, and repeats that crowd each other are seen for what they are', !missed.length, missed.join(' '));
  /* Each of these ran for seconds, or was killed after ten, over a post of
   * 1,000 a's, and the guard let them all through: bounded repeats were not
   * counted, and a group repeated around a ? was not a repeat inside a
   * repeat. */
  const bounded = ['/a{0,999}a{0,999}a{0,999}a{0,999}b/', '/(a?){40}a{40}b/', '/a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?b/',
    '/.*a{0,10}.*zq/', '/.{0,10}a.{0,10}a.{0,10}a.{0,10}a.{0,10}zq/', '/.*a.{0,9}a.{0,9}a.{0,9}zq/', '/.{0,99}a.{0,99}b.{0,99}zq/'];
  const letThrough = bounded.filter(t => !S.slowPattern(body(t)));
  ok('bounded repeats count too: side by side, around a ? in a repeated group, or too many in all', !letThrough.length, letThrough.join(' '));
  const restored = S.fromBackup({ keywords: { enabled: true, terms: bounded.slice(0, 2) } }).keywords.terms;
  ok('…and a backup brings them back as plain words', JSON.stringify(restored) === JSON.stringify(bounded.slice(0, 2).map(body)), JSON.stringify(restored));
  const fine = ['/give\\s?away/i', '/\\bcrypto\\b/i', '/crypto.*scam/', '/(?:crypto|nft)s?/i', '/\\d{3}-\\d{4}/', '/free\\s+money/', '/a+b+/', '/[^\\]]+x/',
    '/colou?r/', '/\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}/', '/(?:https?:\\/\\/)?\\w+/', '/\\d{1,3}(,\\d{3})*/', '/(trump|biden)s?/i'];
  const refused = fine.filter(t => S.slowPattern(body(t)));
  ok('ordinary patterns are not', !refused.length, refused.join(' '));
  ok('one of them is kept as the plain word between its slashes, the rest as typed',
    S.cleanTerm(' /(a+)+$/i ') === '(a+)+$' && S.cleanTerm('/give\\s?away/i') === '/give\\s?away/i' && S.cleanTerm(' crypto ') === 'crypto');
  const imported = S.fromBackup({ keywords: { enabled: true, terms: ['/(a+)+$/', '/lake\\b/i'] } });
  ok('…and so is one in an imported backup', JSON.stringify(imported.keywords.terms) === JSON.stringify(['(a+)+$', '/lake\\b/i']), JSON.stringify(imported.keywords.terms));

  const w = boot(fs.readFileSync(path.join(__dirname, 'fixtures/feed.html'), 'utf8'));
  const $$ = id => w.document.getElementById(id);
  /* What each pattern was run over, counted rather than timed: on a busy
   * machine a timed check failed with nothing wrong. ran[source]: the lengths
   * of the texts a pattern with that source was tested against. */
  const ran = {};
  const reTest = w.RegExp.prototype.test;
  w.RegExp.prototype.test = function (text) {
    (ran[this.source] = ran[this.source] || []).push(String(text).length);
    return reTest.call(this, text);
  };
  const apply = async terms => {
    w.BFX_ENGINE.apply(w.BFX_STORE.merge({ keywords: { enabled: true, terms: terms } }));
    await frame();
  };
  $$('u-organic').append(' ' + 'a'.repeat(28) + '!');
  await apply(['/(a+)+$/']);
  ok('one saved before is read as a plain word: it never runs as a pattern, over the post it would hang on or any other',
    !ran['(a+)+$'] && !$$('u-organic').hasAttribute('data-bfx-hidden-by'), JSON.stringify(ran['(a+)+$']));
  const story = 'the quick brown fox jumps over a lazy dog and then some more words appear in this post. ';
  $$('u-video').append(story.repeat(70) + 'zebra');
  await apply(['/.*a.*zq/']);
  const read = ran['.*a.*zq'] || [];
  const length = $$('u-video').textContent.length;
  ok('a pattern reads only the start of a long post: at most ' + Math.max(0, ...read) + ' of ' + length + ' characters',
    read.length > 0 && Math.max(...read) <= 1000 && length > 5000, JSON.stringify(read));
  w.RegExp.prototype.test = reTest;
  await apply(['zebra']);
  ok('…while a plain word still reads all of it', $$('u-video').getAttribute('data-bfx-hidden-by') === 'keyword');
  await apply(['/zebra/']);
  ok('…and the pattern doesn\'t, past its first thousand characters', !$$('u-video').hasAttribute('data-bfx-hidden-by'));
}

/* The shape check is no proof, so a pattern that still takes long over one
 * post is read as a plain word for the rest of the page: one post's wait, not
 * one per post. The clock here makes every test of a pattern look slow. */
{
  const w = boot(PAGE);
  const S = w.BFX_STORE;
  const words = (...more) => S.merge({ presets: Object.fromEntries(BFX_PRESETS.map(r => [r.id, false])),
    keywords: { enabled: true, terms: ['/photo|giveaway/i'].concat(more) } });
  const now = w.Date.now;
  let slow = 0;
  w.Date.now = function () { return now.call(w.Date) + (slow ? (slow += 200) : 0); };
  slow = 1;
  w.BFX_ENGINE.apply(words());
  await frame();
  const hid = ['u-ok', 'u-kw'].filter(id => w.document.getElementById(id).hasAttribute('data-bfx-hidden-by'));
  ok('a pattern that takes too long over one post is not tried on the posts after it', !hid.length, 'still hid ' + hid.join(', '));
  slow = 0;
  w.BFX_ENGINE.apply(words('zzz'));
  await frame();
  ok('…nor after a settings change, on that page', !w.document.getElementById('u-kw').hasAttribute('data-bfx-hidden-by'));
  const fresh = boot(PAGE);
  fresh.BFX_ENGINE.apply(words());
  await frame();
  ok('…while on a page where it is quick it matches as usual', ['u-ok', 'u-kw'].every(id =>
    fresh.document.getElementById(id).getAttribute('data-bfx-hidden-by') === 'keyword'));
}

/* A word matched anywhere inside another word: blocking "ai" hid every post
 * that said "said". In "quotes" a word (or phrase) must stand on its own. */
console.log('\nwhole words');
const WORDS_PAGE = posts => `<!doctype html><html><body><div role="main"><div role="feed">${
  Object.entries(posts).map(([id, text], i) => `<div data-pagelet="FeedUnit_${i}" role="article" id="${id}">${text}</div>`).join('')
}</div></div></body></html>`;
const wordsOff = () => Object.fromEntries(BFX_PRESETS.map(r => [r.id, false]));
const hiddenFor = async (posts, terms) => {
  const w = boot(WORDS_PAGE(posts));
  w.BFX_ENGINE.apply(w.BFX_STORE.merge({ presets: wordsOff(), keywords: { enabled: true, terms } }));
  await frame();
  return Object.keys(posts).filter(id => w.document.getElementById(id).getAttribute('data-bfx-hidden-by') === 'keyword');
};
{
  const S = BFX_STORE;
  const has = (term, text) => S.wordIn(S.word(term), text.toLowerCase());
  ok('in quotes, a word is found on its own, at either end, and beside punctuation',
    has('"ai"', 'AI tools') && has('"ai"', 'new ai') && has('"ai"', 'an ai-made picture') && has('"ai"', '(ai), again') && has('"ai"', 'ai'));
  ok('…but not inside another word', !has('"ai"', 'she said so') && !has('"ai"', 'maid') && !has('"ai"', 'aim') && !has('"ai"', 'ai2') && !has('"ai"', 'ai_bot'));
  ok('…nor beside a letter of another alphabet, or before an accent written apart', !has('"ai"', 'đai') && !has('"ma"', 'ma\u0303 số'));
  ok('…and a later copy that stands alone still counts', has('"ai"', 'said it: AI'));
  ok('a phrase in quotes is matched whole, too', has('"hot take"', 'my hot take.') && !has('"hot take"', 'a hot takeaway'));
  ok('an end that is not a letter needs no break: "c++" is found before a comma or a word', has('"c++"', 'c++, again') && has('"c++"', 'c++dev'));
  ok('curly quotes from a phone keyboard work the same', has('“ai”', 'AI tools') && !has('“ai”', 'said'));
  ok('without quotes, a word is still found inside others, as before', has('ai', 'she said so') && has('crypto', 'cryptocurrency'));
  ok('empty quotes are a word of their own, not a match for everything', !S.word('""').whole && !has('""', 'anything at all'));

  const posts = { said: 'Then she said hello', ai: 'New AI tools out today', made: 'An AI-made picture', maid: 'Maid service' };
  const quoted = await hiddenFor(posts, ['"ai"']);
  ok('on a page, "ai" in quotes hides the posts about AI and leaves "said" and "maid"', quoted.join() === 'ai,made', quoted.join());
  const bare = await hiddenFor(posts, ['ai']);
  ok('…while ai without them hides all four, as it did', bare.join() === 'said,ai,made,maid', bare.join());
}

/* "bong da" missed "bóng đá", and a word typed with xrnkey (one character
 * for "á") missed the same word a site wrote as "a" and the accent after
 * it. A word typed without accents now reads the text without them; one
 * typed with them reads it in the same Unicode form. */
console.log('\naccents');
{
  const S = BFX_STORE;
  /* As the engine reads a post for a word. */
  const has = (term, text) => {
    const w = S.word(term);
    const form = S.plainForm(text);
    return S.wordIn(w, w.blind ? S.fold(form) : form);
  };
  const NFD = s => s.normalize('NFD');
  ok('accents come off, and đ is a d', S.fold('Bóng Đá đẹp') === 'Bong Da dep' && S.fold(NFD('Tiếng Việt')) === 'Tieng Viet');
  ok('a word typed without accents finds the text with them', has('bong da', 'Kết quả bóng đá tối nay') && has('Bong Da', 'BÓNG ĐÁ'));
  ok('…written either way', has('bong da', NFD('Lịch bóng đá')));
  ok('a word typed with accents finds them written either way', has('bóng đá', 'Kết quả bóng đá') && has('bóng đá', NFD('Kết quả bóng đá')) &&
    has(NFD('bóng đá'), 'Kết quả bóng đá'));
  ok('…but only those accents: "má" leaves "ma" and "mà" alone', has('má', 'Má ơi') && !has('má', 'con ma') && !has('má', 'mà thôi'));
  ok('…while "ma" without them finds all three', has('ma', 'má') && has('ma', 'mà') && has('ma', NFD('mã')));
  ok('quotes and no accents together: "da" is the word đá, not the start of đang',
    has('"da"', 'bóng đá') && !has('"da"', 'đang đi') && has('"đang"', 'Đang đi') && !has('"đang"', 'dang dở'));
  ok('a word in another alphabet is left as it is', has('ДОМ', 'мой дом') && has('東京', '東京タワー'));
  /* Taking every mark off made は, which has none, blind, and turned ば and
   * ぱ in the text into は: blocking one word hid two others. */
  ok('kana keep their voicing marks: "は" leaves "ばか" and "ぱん" alone', has('は', 'はな') && !has('は', 'ばか') && !has('は', NFD('ぱん')));
  ok('…and "ば" finds ば however it is written', has('ば', 'ばか') && has('ば', NFD('ばか')) && has(NFD('ば'), 'ばか'));

  const posts = { nfc: 'Kết quả bóng đá tối nay', nfd: NFD('Lịch bóng đá cuối tuần'), other: 'Hoa đẹp quá', bare: 'bong da 24h' };
  const blind = await hiddenFor(posts, ['bong da']);
  ok('on a page, "bong da" hides the posts with bóng đá, however written, and without accents', blind.join() === 'nfc,nfd,bare', blind.join());
  const typed = await hiddenFor(posts, ['bóng đá']);
  ok('…and "bóng đá" those with it, however written, but not the one without', typed.join() === 'nfc,nfd', typed.join());
  const pattern = await hiddenFor(posts, ['/lịch bóng/i']);
  ok('a /regex/ with accents finds text written with the accent apart', pattern.join() === 'nfd', pattern.join());
}

/* Every change of settings, and every new address, showed everything hidden
 * and judged every post again, in every open tab of every site: a switch
 * flipped for Reddit did that on Facebook, and so did opening and closing a
 * post. Each record here is something shown again, or hidden again. */
console.log('\nwhat a change of settings or page redoes');
{
  const feed = fs.readFileSync(path.join(__dirname, 'fixtures/feed.html'), 'utf8');
  const shownAgain = async (w, act) => {
    const records = [];
    const mo = new w.MutationObserver(list => records.push(...list));
    mo.observe(w.document.documentElement, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-bfx-hidden-by'] });
    await act();
    await frame();
    records.push(...mo.takeRecords());
    mo.disconnect();
    return records.filter(r => r.oldValue !== null).map(r => (r.target.id || r.target.tagName) + ':' + r.oldValue);
  };
  const copy = s => JSON.parse(JSON.stringify(s));
  const w = boot(feed);
  const S = w.BFX_STORE;
  const by = id => w.document.getElementById(id).getAttribute('data-bfx-hidden-by');
  const base = S.merge({ keywords: { enabled: true, terms: ['crypto'] } });
  w.BFX_ENGINE.apply(base);
  await frame();
  const other = copy(base);
  other.sites.reddit.presets.recommended = false;
  const otherSite = await shownAgain(w, () => w.BFX_ENGINE.apply(other));
  ok('a switch flipped for another site changes nothing here', by('u-ad') === 'sponsored' && !otherSite.length, otherSite.join(' '));
  const picked = copy(other);
  picked.sites.facebook.custom = [{ id: 'p1', selector: '[data-focus-target="stories"]', label: 'Stories', scope: 'all', path: '/', enabled: true }];
  const pickedOnly = await shownAgain(w, () => w.BFX_ENGINE.apply(picked));
  ok('a picked rule changes only its own sheet', !pickedOnly.length &&
    backgrounds.get(w).sheets.some(css => css.includes('data-focus-target')), pickedOnly.join(' '));
  const lake = copy(picked);
  lake.keywords.terms = ['crypto', 'lake'];
  const wordAdded = await shownAgain(w, () => w.BFX_ENGINE.apply(lake));
  ok('a new word hides its posts and shows nothing hidden by a rule again',
    by('u-organic') === 'keyword' && by('u-ad') === 'sponsored' && wordAdded.every(r => r.endsWith(':keyword')), wordAdded.join(' '));
  const wordGone = await shownAgain(w, () => w.BFX_ENGINE.apply(picked));
  ok('…and a word taken off brings back only its own posts', !by('u-organic') && by('u-kw') === 'keyword' &&
    by('u-ad') === 'sponsored' && wordGone.every(r => r.endsWith(':keyword')), wordGone.join(' '));
  const noSuggested = copy(picked);
  noSuggested.sites.facebook.presets.suggested = false;
  const hadSuggested = by('u-sug') === 'suggested';
  w.BFX_ENGINE.apply(noSuggested);
  ok('…while a switch on this site still redoes the page', hadSuggested && !by('u-sug'));

  /* The address, as the bootstrap watches it. */
  const page = async (html, url, settings) => {
    const p = boot(html, url);
    p.chrome.storage.local.set({ bfx: settings || p.BFX_STORE.merge(null) });
    p.eval(fs.readFileSync(path.join(root, 'src/content/main.js'), 'utf8'));
    await frame();
    return p;
  };
  const go = (p, to) => async () => {
    p.history.pushState({}, '', to);
    p.dispatchEvent(new p.PopStateEvent('popstate'));
    await new Promise(r => setTimeout(r, 10));
  };
  const scoped = S.merge({ keywords: { enabled: true, terms: ['crypto'] }, sites: { facebook: { custom: [
    { id: 'g', selector: '[data-focus-target="stories"]', label: 'Stories', scope: 'path', path: '/groups/', enabled: true }] } } });
  const fb = await page(feed, 'https://www.facebook.com/', scoped);
  const opened = await shownAgain(fb, go(fb, '/groups/'));
  ok('a new page on Facebook shows nothing hidden again', fb.document.querySelector('[data-bfx-hidden-by]') && !opened.length, opened.join(' '));
  ok('…and brings in a picked rule kept to that page', backgrounds.get(fb).sheets.some(css => css.includes('data-focus-target')));
  await go(fb, '/')();
  await frame();
  ok('…which leaves again with it', !backgrounds.get(fb).sheets.length, JSON.stringify(backgrounds.get(fb).sheets));

  const x = fs.readFileSync(path.join(__dirname, 'fixtures/x.html'), 'utf8');
  const xp = await page(x, 'https://x.com/home');
  const xBy = id => xp.document.getElementById(id).getAttribute('data-bfx-hidden-by');
  const post = await shownAgain(xp, go(xp, '/alice/status/111'));
  ok('on X, opening a post shows nothing hidden again', xBy('cell-wtf-user') === 'whoToFollow' && !post.length, post.join(' '));
  await go(xp, '/alice/following')();
  await frame();
  ok('…while a page that lists accounts, which Who to follow reads, is judged again', !xBy('cell-wtf-user'), xBy('cell-wtf-user'));
  await go(xp, '/hashtag/cats')();
  await frame();
  await go(xp, '/hashtag/cats?f=user')();
  await frame();
  ok('…as is a People tab, which only the query names', !xBy('cell-wtf-user'), xBy('cell-wtf-user'));
}

/* The background page's side of it: each sheet goes in as a user style, the
 * kind a page cannot outrank or read, into the document that asked for it. */
console.log('\nthe background page');
{
  const calls = [];
  let onMessage = null;
  let onInstalled = null;
  let onUpdate = null;
  let reloads = 0;
  let writes = 0;
  const none = { addListener: () => {} };
  const chrome = {
    runtime: { id: 'xrnsoc', onMessage: { addListener: fn => { onMessage = fn; } }, onInstalled: { addListener: fn => { onInstalled = fn; } }, onStartup: none,
      onUpdateAvailable: { addListener: fn => { onUpdate = fn; } }, reload: () => { reloads++; } },
    storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => { writes++; if (cb) cb(); } }, onChanged: none },
    commands: { onCommand: none },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, clear: () => {}, onAlarm: none },
    tabs: { query: () => Promise.resolve([]), sendMessage: () => Promise.resolve() },
    scripting: {
      insertCSS: d => { calls.push(['insert', d]); return Promise.resolve(); },
      removeCSS: d => { calls.push(['remove', d]); return Promise.resolve(); }
    }
  };
  const worker = vm.createContext({ chrome, console });
  worker.self = worker;
  for (const file of ['src/common/sites.js', 'src/common/storage.js', 'src/background/service-worker.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), worker);
  }
  if (onUpdate) onUpdate({ version: '9.9.9' });
  ok('a new version from the .crx update channel is taken at once, not when the worker next sleeps', reloads === 1, reloads);
  const ask = (msg, sender) => new Promise(resolve => {
    if (!onMessage) return resolve(null);
    if (onMessage(msg, sender, resolve) !== true) resolve(null);
  });
  const css = { add: ['a{display:none !important}'], remove: ['b{display:none !important}'] };
  const steps = list => list.map(([op, d]) => op + ' ' + d.css).join(', ');
  const chromeTab = await ask(Object.assign({ type: 'bfx:css' }, css), { tab: { id: 7 }, frameId: 0, documentId: 'doc-1' });
  const first = calls.splice(0);
  ok('in Chrome a sheet goes into the very document that sent it, as a user style, before the old one comes out',
    !!chromeTab && chromeTab.ok && first.every(([, d]) => d.origin === 'USER' &&
      JSON.stringify(d.target) === '{"tabId":7,"documentIds":["doc-1"]}') &&
    steps(first) === 'insert a{display:none !important}, remove b{display:none !important}',
    JSON.stringify(first));
  /* Taking each sheet out before putting it in cost two calls a picked rule
   * on every page load; only one the tab may already have needs it. */
  await ask(Object.assign({ type: 'bfx:css', again: css.add }, css), { tab: { id: 7 }, frameId: 0, documentId: 'doc-1' });
  const resent = calls.splice(0);
  ok('…and a sheet sent again, whose answer was lost, comes out first, so it is in once',
    steps(resent) === 'remove a{display:none !important}, insert a{display:none !important}, remove b{display:none !important}', steps(resent));
  const firefoxTab = await ask(Object.assign({ type: 'bfx:css' }, css), { tab: { id: 7 }, frameId: 0 });
  const next = calls.splice(0);
  ok('Firefox names no document: then it is the frame that sent it', !!firefoxTab && firefoxTab.ok && next.length === 2 &&
    next.every(([, d]) => JSON.stringify(d.target) === '{"tabId":7,"frameIds":[0]}'), JSON.stringify(next));
  const fromPopup = await ask(Object.assign({ type: 'bfx:css' }, css), { id: 'xrnsoc', url: 'chrome-extension://x/src/popup/popup.html' });
  ok('a message from anywhere but a tab injects nothing', fromPopup === null && calls.length === 0, JSON.stringify(calls));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  ok('the manifest asks for the scripting permission it needs, and alarms for the end of a timed pause',
    manifest.permissions.includes('scripting') && manifest.permissions.includes('alarms'));
  /* Every tab the extension reads or acts on is a supported site, which the
   * host permissions cover; activeTab only widened what a click on the icon
   * granted on any other site. */
  ok('…and for nothing it does not use', JSON.stringify(manifest.permissions.slice().sort()) === '["alarms","scripting","storage"]',
    JSON.stringify(manifest.permissions));
  /* package.json stayed at 2.0.3 while the manifest went on to 2.0.6: the
   * version lives in three files, and a bump has to reach them all. */
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const versions = [manifest.version, pkg.version, lock.version, lock.packages[''].version];
  ok('package.json and its lockfile carry the manifest\'s version', versions.every(v => v === manifest.version),
    'manifest, package.json, lockfile: ' + versions.join(' / '));
  /* addons.mozilla.org wants new listings to say what they collect; Firefox
   * 140 and newer show it when installing. Older Firefox ignores the key, so
   * the minimum stays 128 (npm run test:firefox loads it). */
  const gecko = manifest.browser_specific_settings.gecko;
  ok('the Firefox settings say no data is collected, and Firefox 128 is still the minimum',
    gecko.id === 'xrnsoc@xern.dev' && gecko.strict_min_version === '128.0' &&
    JSON.stringify(gecko.data_collection_permissions) === '{"required":["none"]}', JSON.stringify(gecko));
  /* The tab's side: it names the sheets whose answer was lost. */
  {
    const w = boot(PAGE);
    const sent = [];
    let lose = true;
    const send = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = (msg, cb) => {
      sent.push(JSON.parse(JSON.stringify(msg)));
      if (lose) { lose = false; setTimeout(() => cb(undefined), 0); } else send(msg, cb);
    };
    const rules = (...ids) => w.BFX_STORE.merge({ sites: { facebook: { custom: ids.map(id => ({ id, selector: '#' + id, scope: 'all', enabled: true })) } } });
    const sheet = id => '#' + id + ':not(#bfx-z){display:none !important}';
    w.BFX_ENGINE.apply(rules('one', 'two'));
    await frame();
    ok('a page load sends its picked sheets once each, none to take out first',
      sent.length === 1 && sent[0].add.length === 2 && !(sent[0].again || []).length, JSON.stringify(sent));
    w.BFX_ENGINE.apply(rules('one'));
    await frame();
    const last = sent[sent.length - 1];
    ok('after a lost answer, a sheet still wanted is sent as one that may be in, and one no longer wanted comes out',
      sent.length === 2 && last.add.join() === sheet('one') && (last.again || []).join() === sheet('one') && last.remove.join() === sheet('two'),
      JSON.stringify(last));
  }
  /* It wrote back what it read, which undid a change made in between. */
  onInstalled({ reason: 'update' });
  await frame();
  ok('installing or updating writes no settings', writes === 0, writes + ' writes');
}

/* Settings writes are read-modify-writes, and two that overlapped were built
 * from the same read: the later one undid the earlier. Storage here answers
 * a moment later, as the browser's does. */
console.log('\nsettings writes');
{
  const w = boot(PAGE);
  const S = w.BFX_STORE;
  const stored = {};
  let refuse = null;
  let unreadable = false;
  const later = fn => setTimeout(fn, 1);
  const failing = (message, cb) => { w.chrome.runtime.lastError = { message }; cb(); w.chrome.runtime.lastError = null; };
  w.chrome.storage.local = {
    get: (k, cb) => later(() => unreadable ? failing('read failed', () => cb(undefined)) : cb({ [k]: stored[k] && JSON.parse(JSON.stringify(stored[k])) })),
    set: (o, cb) => later(() => refuse ? failing(refuse, cb) : (Object.assign(stored, JSON.parse(JSON.stringify(o))), cb()))
  };
  await Promise.all([S.update(s => { s.placeholders = true; }), S.update(s => { s.keywords.enabled = true; })]);
  const both = await S.get();
  ok('two writes made together both land', both.placeholders === true && both.keywords.enabled === true,
    JSON.stringify({ placeholders: both.placeholders, words: both.keywords.enabled }));
  refuse = 'QUOTA_BYTES quota exceeded';
  const refused = await S.update(s => { s.enabled = false; }).then(() => 'saved', e => e.message);
  refuse = null;
  ok('a write storage refuses is reported as not saved', refused === 'QUOTA_BYTES quota exceeded', refused);
  const after = await S.update(s => { s.placeholders = false; }).then(() => S.get());
  ok('…and holds up no write after it', after.placeholders === false && after.enabled === true);
  unreadable = true;
  const unread = await S.update(s => { s.placeholders = true; }).then(() => 'saved', e => e.message);
  unreadable = false;
  ok('a write is never built on settings that could not be read', unread === 'read failed' &&
    stored.bfx.keywords.enabled === true && stored.bfx.placeholders === false, unread);
}

/* Pause all stayed on until someone remembered to resume. A timed pause
 * ends by itself: the settings read as running once its time is up, the
 * page takes them, and the background page writes them back. */
console.log('\ntimed pause');
{
  const S = BFX_STORE;
  const soon = ms => Date.now() + ms;
  const during = S.merge({ enabled: false, pausedUntil: soon(60000) });
  ok('during a timed pause the settings read as paused, until then', during.enabled === false && during.pausedUntil > Date.now() &&
    S.view(during, 'facebook').enabled === false);
  const over = S.merge({ enabled: false, pausedUntil: soon(-1) });
  ok('…and once it is over, as running, with nothing written', over.enabled === true && over.pausedUntil === 0 && S.view(over, 'reddit').enabled === true);
  ok('a pause with no end stays', S.merge({ enabled: false }).enabled === false && S.merge({ enabled: false, pausedUntil: 0 }).enabled === false);
  ok('an end left behind by a resume means nothing', S.merge({ enabled: true, pausedUntil: soon(60000) }).pausedUntil === 0);
  ok('settings from before timed pauses read as they did', S.merge({ enabled: true }).enabled === true && S.merge({ enabled: false }).pausedUntil === 0);
  const fifteen = S.pause(S.merge(null), 15);
  ok('pausing for 15 minutes ends 15 minutes from now', !fifteen.enabled && Math.abs(fifteen.pausedUntil - soon(15 * 60000)) < 1000);
  const forever = S.pause(S.merge({ enabled: false, pausedUntil: soon(60000) }), 0);
  ok('…pausing with no end clears an end', !forever.enabled && forever.pausedUntil === 0);
  const resumed = S.pause(S.merge({ enabled: false, pausedUntil: soon(60000) }), null);
  ok('…and resuming clears both', resumed.enabled && resumed.pausedUntil === 0);
  const backup = S.toBackup(S.merge({ enabled: false, pausedUntil: soon(60000) }));
  ok('a backup taken during a timed pause restores to running, here and in a version that does not know it',
    backup.settings.enabled === true && !('pausedUntil' in backup.settings) && S.fromBackup(backup).enabled === true);
  ok('…while one taken during a pause with no end keeps it', S.fromBackup(S.toBackup(S.merge({ enabled: false }))).enabled === false);

  /* A tab, with the bootstrap, paused for a moment. */
  const p = boot(PAGE);
  p.chrome.storage.local.set({ bfx: { enabled: false, pausedUntil: p.Date.now() + 300 } });
  p.eval(fs.readFileSync(path.join(root, 'src/content/main.js'), 'utf8'));
  await frame();
  const adHidden = () => p.document.getElementById('u-ad').getAttribute('data-bfx-hidden-by') === 'sponsored';
  ok('a tab opened during a timed pause hides nothing', !adHidden() && !p.document.querySelector('[data-bfx-hidden-by]'));
  await new Promise(r => setTimeout(r, 450));
  await frame();
  ok('…and when the time is up it hides again by itself, with nothing written', adHidden());

  /* The background page: the badge, the alarm, and the shortcut. */
  let stored = { bfx: { enabled: false, pausedUntil: Date.now() + 60000 } };
  const alarms = {};
  const badge = [];
  let onAlarm = null;
  let onChanged = null;
  let onCommand = null;
  const none = { addListener: () => {} };
  const chrome = {
    runtime: { id: 'xrnsoc', onMessage: none, onInstalled: none, onStartup: none },
    storage: { local: {
      get: (k, cb) => setTimeout(() => cb(JSON.parse(JSON.stringify(stored))), 1),
      set: (o, cb) => setTimeout(() => {
        const old = stored.bfx;
        stored = JSON.parse(JSON.stringify(o));
        cb();
        if (onChanged) onChanged({ bfx: { oldValue: old, newValue: stored.bfx } }, 'local');
      }, 1)
    }, onChanged: { addListener: fn => { onChanged = fn; } } },
    commands: { onCommand: { addListener: fn => { onCommand = fn; } } },
    action: { setBadgeText: d => badge.push(d.text), setBadgeBackgroundColor: () => {} },
    alarms: { create: (name, info) => { alarms[name] = info.when; }, clear: name => { delete alarms[name]; },
      onAlarm: { addListener: fn => { onAlarm = fn; } } },
    tabs: { query: () => Promise.resolve([]), sendMessage: () => Promise.resolve() },
    scripting: { insertCSS: () => Promise.resolve(), removeCSS: () => Promise.resolve() }
  };
  const worker = vm.createContext({ chrome, console, navigator: {} });
  worker.self = worker;
  for (const file of ['src/common/sites.js', 'src/common/storage.js', 'src/background/service-worker.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), worker);
  }
  onChanged({ bfx: { newValue: stored.bfx } }, 'local');
  ok('the background page sets an alarm for the end of a timed pause, and the badge says off',
    alarms.resume === stored.bfx.pausedUntil && badge[badge.length - 1] === 'off', JSON.stringify(alarms));
  stored.bfx.pausedUntil = Date.now() - 1;
  onAlarm({ name: 'resume' });
  await frame();
  ok('…which, when it goes off, writes the settings as running: the badge clears and every tab hears it',
    stored.bfx.enabled === true && stored.bfx.pausedUntil === 0 && badge[badge.length - 1] === '' && !('resume' in alarms),
    JSON.stringify(stored.bfx) + ' / ' + badge.join(','));
  stored = { bfx: { enabled: false, pausedUntil: Date.now() + 60000 } };
  onCommand('toggle-master');
  await frame();
  ok('the pause shortcut during a timed pause resumes', stored.bfx.enabled === true, JSON.stringify(stored.bfx));
  onCommand('toggle-master');
  await frame();
  ok('…and pressed again pauses with no end', stored.bfx.enabled === false && stored.bfx.pausedUntil === 0 && !('resume' in alarms),
    JSON.stringify(stored.bfx));
}

/* The popup, run as the browser runs it, over storage that can refuse and a
 * tab that may not answer. */
console.log('\nthe popup');
/* `tabs`, when given, are every open tab ({ id, url, active, lastAccessed,
 * openerTabId }; a tab of a site xrnsoc has no access to has no url), and
 * `own` is the popup's own tab when the browser opened it as one. */
const bootPopup = async ({ tabAnswers = true, stored = {}, tabs = null, own = undefined } = {}) => {
  const html = fs.readFileSync(path.join(root, 'src/popup/popup.html'), 'utf8');
  const { window: p } = new JSDOM(html, { url: 'https://popup.test/src/popup/popup.html', pretendToBeVisual: true, runScripts: 'outside-only' });
  const io = { stored, refuse: null, sent: [], sentTo: [], reloaded: [], shown: [], removed: [], closed: false };
  const failing = (message, cb, arg) => { p.chrome.runtime.lastError = { message }; cb(arg); p.chrome.runtime.lastError = null; };
  p.chrome = {
    storage: {
      local: {
        get: (k, cb) => setTimeout(() => cb({ [k]: io.stored[k] && JSON.parse(JSON.stringify(io.stored[k])) }), 1),
        set: (o, cb) => setTimeout(() => {
          if (io.refuse) return failing(io.refuse, cb);
          Object.assign(io.stored, JSON.parse(JSON.stringify(o)));
          cb();
        }, 1)
      },
      onChanged: { addListener: () => {} }
    },
    runtime: { lastError: null, openOptionsPage: () => {} },
    tabs: {
      query: (q, cb) => cb(tabs ? tabs.filter(t => !q.active || t.active).map(t => Object.assign({}, t))
        : [{ id: 1, url: 'https://www.facebook.com/' }]),
      getCurrent: cb => setTimeout(() => cb(own && Object.assign({}, own)), 1),
      sendMessage: (id, msg, cb) => {
        io.sent.push(msg.type);
        io.sentTo.push(id);
        if (!cb) return;
        setTimeout(() => tabAnswers ? cb({ ok: true }) : failing('Could not establish connection. Receiving end does not exist.', cb), 1);
      },
      reload: id => { io.reloaded.push(id); },
      update: (id, props, cb) => { if (props.active) io.shown.push(id); if (cb) cb(); },
      remove: (id, cb) => { io.removed.push(id); if (cb) cb(); }
    }
  };
  p.close = () => { io.closed = true; };
  for (const src of Array.from(p.document.querySelectorAll('script[src]')).map(s => s.getAttribute('src'))) {
    p.eval(fs.readFileSync(path.join(root, 'src/popup', src), 'utf8'));
  }
  await frame();
  return { p, io, $: id => p.document.getElementById(id) };
};
{
  const { p, io, $: $p } = await bootPopup();
  const stored = io.stored;
  const flip = on => { $p('siteEnabled').checked = on; $p('siteEnabled').dispatchEvent(new p.Event('change')); };
  ok('it opens on the tab\'s site', $p('siteName').textContent === 'Facebook', $p('siteName').textContent);
  flip(false);
  await frame();
  ok('a switch flipped is saved', stored.bfx && stored.bfx.sites.facebook.enabled === false && $p('tallyWord').textContent === 'Off here',
    $p('tallyWord').textContent);
  io.refuse = 'QUOTA_BYTES quota exceeded';
  flip(true);
  await frame();
  ok('one storage refuses goes back to what is stored, and says Not saved',
    stored.bfx.sites.facebook.enabled === false && !$p('siteEnabled').checked && $p('tallyWord').textContent === 'Not saved',
    $p('tallyWord').textContent + ' / checked ' + $p('siteEnabled').checked);
  io.refuse = null;
  flip(true);
  await frame();
  ok('…until a write goes through', stored.bfx.sites.facebook.enabled === true && $p('tallyWord').textContent !== 'Not saved',
    $p('tallyWord').textContent);
  $p('pick').click();
  await frame();
  ok('Hide something starts the picker in the tab and closes the popup', io.sent.includes('bfx:pick') && io.closed && !io.reloaded.length);
}
/* A timed pause, started from the popup's Sites screen: home counts it
 * down, Resume ends it early, and it ends by itself. */
{
  const { p, io, $: $p } = await bootPopup();
  const tally = () => $p('tallyWord').textContent;
  const home = () => p.document.querySelector('[data-view="home"]').classList.contains('is-on');
  $p('siteButton').click();
  p.document.querySelector('.for[data-minutes="15"]').click();
  await frame();
  const b = io.stored.bfx || {};
  ok('Pause for 15 min pauses every site for 15 minutes', b.enabled === false && Math.abs(b.pausedUntil - (Date.now() + 15 * 60000)) < 2000,
    JSON.stringify({ enabled: b.enabled, pausedUntil: b.pausedUntil }));
  ok('…and goes home, which counts it down beside Resume', home() && /^Paused · 1[45]:\d\d$/.test(tally()) && !$p('resume').hidden && $p('paused').checked, tally());
  $p('resume').click();
  await frame();
  ok('Resume ends it early', io.stored.bfx.enabled === true && io.stored.bfx.pausedUntil === 0 && !/Paused/.test(tally()) && $p('resume').hidden, tally());
  p.document.querySelector('.for[data-minutes="60"]').click();
  await frame();
  ok('Pause for 1 h counts down from the hour', /^Paused · (1:00:00|59:59)$/.test(tally()) && io.stored.bfx.pausedUntil > Date.now() + 59 * 60000, tally());
  $p('paused').checked = true;
  $p('paused').dispatchEvent(new p.Event('change'));
  await frame();
  ok('Pause all sites turns it into a pause with no end', io.stored.bfx.enabled === false && io.stored.bfx.pausedUntil === 0 && tally() === 'Paused', tally());
}
{
  const { $: $p } = await bootPopup({ stored: { bfx: { enabled: false, pausedUntil: Date.now() + 1500 } } });
  const tally = () => $p('tallyWord').textContent;
  ok('opened during a timed pause, the popup shows what is left of it', /^Paused · 0:0[12]$/.test(tally()), tally());
  await new Promise(r => setTimeout(r, 1800));
  ok('…and when it ends, shows the site running again, with nothing written', !/Paused/.test(tally()) && $p('resume').hidden && !$p('siteSwitch').hidden, tally());
}
/* A tab opened before the install or an update has no content script, so
 * nothing answered and Hide something did nothing at all. */
{
  const { io, $: $p } = await bootPopup({ tabAnswers: false });
  ok('on a tab that does not answer, the button says Reload tab', $p('pickLabel').textContent === 'Reload tab', $p('pickLabel').textContent);
  $p('pick').click();
  await frame();
  ok('…and reloads it', io.reloaded.join() === '1' && io.closed, JSON.stringify(io));
}
/* A phone browser (Quetta) can open the popup as a tab of its own. That tab
 * is then the active one, so the popup showed Facebook whatever page it was
 * opened from, counted nothing, and Hide something was greyed out: the touch
 * picker could not be started on the phone at all. */
{
  const own = { id: 9, active: true, openerTabId: 4 };
  const tabs = [
    own,
    { id: 3, url: 'https://www.facebook.com/', lastAccessed: 300 },
    { id: 4, url: 'https://www.reddit.com/r/cats/', lastAccessed: 200 },
    { id: 5, lastAccessed: 400 }
  ];
  const { io, $: $p } = await bootPopup({ tabs, own });
  ok('opened as a tab of its own, it shows the site of the page it was opened from',
    $p('siteName').textContent === 'Reddit' && !$p('pick').disabled && io.sentTo[0] === 4,
    $p('siteName').textContent + ' / pick ' + ($p('pick').disabled ? 'off' : 'on') + ' / asked ' + io.sentTo.join());
  $p('pick').click();
  await frame();
  ok('…and Hide something starts the picker there, brings that page to the front and closes itself',
    io.sentTo[io.sentTo.length - 1] === 4 && io.sent.includes('bfx:pick') && io.shown.join() === '4' && io.removed.join() === '9',
    JSON.stringify({ to: io.sentTo, shown: io.shown, removed: io.removed }));
}
{
  const own = { id: 9, active: true };
  const { io, $: $p } = await bootPopup({ own, tabs: [own,
    { id: 3, url: 'https://www.facebook.com/', lastAccessed: 300 },
    { id: 4, url: 'https://www.reddit.com/', lastAccessed: 200 },
    { id: 5, lastAccessed: 400 }] });
  ok('with no word of where it was opened from, it takes the supported site used last',
    $p('siteName').textContent === 'Facebook' && !$p('pick').disabled && io.sentTo[0] === 3, $p('siteName').textContent + ' / ' + io.sentTo.join());
}
{
  const own = { id: 9, active: true, openerTabId: 5 };
  const { io, $: $p } = await bootPopup({ own, tabs: [own,
    { id: 4, url: 'https://www.reddit.com/', lastAccessed: 200 },
    { id: 5, lastAccessed: 400 }] });
  ok('opened from a page of another site, it picks no tab behind it', $p('pick').disabled && !io.sentTo.length, io.sentTo.join());
}
{
  const { io, $: $p } = await bootPopup({ tabs: [
    { id: 4, url: 'https://www.reddit.com/', lastAccessed: 200 },
    { id: 5, active: true, lastAccessed: 400 }] });
  ok('a real popup over a page of another site still waits for a site', $p('pick').disabled && !io.sentTo.length, io.sentTo.join());
}
/* The delete beside a picked rule took it at once, with no way back, where
 * Reset asks first: one slip of a finger on the phone and it was gone. */
{
  const picks = [
    { id: 'p1', selector: '#top', label: 'Top banner', scope: 'all', path: '/', enabled: true, createdAt: 1 },
    { id: 'p2', selector: '#groups', label: 'Group list', scope: 'path', path: '/groups/', enabled: false, createdAt: 2 },
    { id: 'p3', selector: '#foot', label: 'Footer links', scope: 'all', path: '/', enabled: true, createdAt: 3 }
  ];
  const { p, io, $: $p } = await bootPopup({ stored: { bfx: { sites: { facebook: { custom: JSON.parse(JSON.stringify(picks)) } } } } });
  const kept = () => io.stored.bfx.sites.facebook.custom;
  const ids = () => kept().map(r => r.id).join();
  const del = async label => {
    const button = $p('custom').querySelector(`.delete[aria-label="Delete ${label}"]`);
    if (button) button.click();
    await frame();
  };
  const bar = () => $p('undo');
  const shown = () => !!bar() && !bar().hidden;
  const undo = async () => { if (bar()) bar().click(); await frame(); };
  await del('Group list');
  ok('a picked rule deleted goes at once, and Undo is offered', ids() === 'p1,p3' && shown(), ids());
  ok('…as a bar that says Undo and nothing else', !!bar() && bar().textContent.trim() === 'Undo', bar() && bar().textContent);
  await undo();
  ok('Undo puts it back where it was, switched off and on its own page as before',
    ids() === 'p1,p2,p3' && JSON.stringify(kept()[1]) === JSON.stringify(picks[1]) && !shown(), JSON.stringify(kept()));
  ok('…and it is listed again', $p('custom').querySelectorAll('.picked').length === 3 && $p('pickedPip').textContent === '3');
  await del('Top banner');
  await del('Footer links');
  ok('two deleted in a row are both gone, with Undo up', ids() === 'p2' && shown(), ids());
  await undo();
  ok('Undo brings back the last one first', ids() === 'p2,p3' && shown(), ids());
  await undo();
  ok('…and again, the one before, in its place', ids() === 'p1,p2,p3' && !shown(), ids());
  /* Time runs fast from here: any wait of a second or more takes 100 ms. */
  const wait = p.setTimeout;
  p.setTimeout = (fn, ms, ...rest) => wait.call(p, fn, ms >= 1000 ? 100 : ms, ...rest);
  await del('Group list');
  await new Promise(r => setTimeout(r, 200));
  ok('left alone, the bar goes and the rule stays deleted', ids() === 'p1,p3' && !shown(), ids());
  io.refuse = 'QUOTA_BYTES quota exceeded';
  await del('Footer links');
  ok('a delete storage refuses offers no Undo', ids() === 'p1,p3' && !shown(), ids());
}
/* Pause feed's number of posts, set beside its switch. */
{
  const { p, io, $: $p } = await bootPopup({ stored: { bfx: { sites: { facebook: { presets: { feedPause: true } } } } } });
  p.document.querySelector('.group[data-group="Feed"] .group-main').click();
  await frame();
  const row = Array.from(p.document.querySelectorAll('#groups .rule')).find(r => r.querySelector('.rule-text').textContent === 'Pause feed');
  const field = row && row.querySelector('.amount-num');
  const [less, more] = row ? row.querySelectorAll('.amount-step') : [];
  const fb = () => io.stored.bfx.sites.facebook;
  const type = async (text, how) => {
    field.value = text;
    if (how === 'Enter') field.dispatchEvent(new p.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    else field.dispatchEvent(new p.Event('change', { bubbles: true }));
    await frame();
  };
  ok('Pause feed\'s row has − and + around its number, 10 to start, and it is the only row with one',
    !!field && field.value === '10' && field.type === 'number' && p.document.querySelectorAll('#groups .amount').length === 1,
    field && field.value);
  ok('…and no words: the row reads its label and nothing else', row.textContent === 'Pause feed', JSON.stringify(row.textContent));
  more.click();
  await frame();
  ok('+ saves one more', fb().amounts.feedPause === 11 && field.value === '11', JSON.stringify(fb().amounts));
  more.click(); more.click(); more.click();
  await frame();
  ok('three presses in a row all count', fb().amounts.feedPause === 14 && field.value === '14', JSON.stringify(fb().amounts));
  less.click();
  await frame();
  ok('− saves one fewer', fb().amounts.feedPause === 13 && field.value === '13', JSON.stringify(fb().amounts));
  ok('pressing them leaves the switch as it was', fb().presets.feedPause === true && row.querySelector('.switch input').checked);
  await type('70');
  ok('a number typed past 50 is saved as 50, and + stops there', fb().amounts.feedPause === 50 && field.value === '50' && more.disabled && !less.disabled,
    fb().amounts.feedPause + ' / ' + field.value);
  await type('2');
  ok('one under 3 as 3, and − stops there', fb().amounts.feedPause === 3 && field.value === '3' && less.disabled && !more.disabled,
    fb().amounts.feedPause + ' / ' + field.value);
  await type('12.4', 'Enter');
  ok('Enter saves what is typed, whole', fb().amounts.feedPause === 12 && field.value === '12', fb().amounts.feedPause + ' / ' + field.value);
  await type('');
  ok('a field emptied goes back to the number saved', fb().amounts.feedPause === 12 && field.value === '12', fb().amounts.feedPause + ' / ' + field.value);
  io.refuse = 'QUOTA_BYTES quota exceeded';
  more.click();
  await frame();
  ok('a press storage refuses shows the number stored, and says Not saved',
    fb().amounts.feedPause === 12 && field.value === '12' && $p('tallyWord').textContent === 'Not saved', field.value + ' / ' + $p('tallyWord').textContent);
  io.refuse = null;
}

/* A tab in the background was scanned four times a second for as long as its
 * page kept changing, and looked at its address every second. Nobody sees it:
 * it settles once loaded, then is looked at ever more seldom, and is caught
 * up the moment it is shown. */
console.log('\na tab in the background');
{
  const w = boot(fs.readFileSync(path.join(__dirname, 'fixtures/feed.html'), 'utf8'));
  const doc = w.document;
  let hidden = true;
  Object.defineProperty(doc, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  const show = on => { hidden = !on; doc.dispatchEvent(new w.Event('visibilitychange')); };
  /* What main.js asks of the browser, run for real over the engine. */
  const intervals = new Set();
  const { setInterval: every, clearInterval: stop } = w;
  w.setInterval = (fn, ms) => { const t = every(fn, ms); intervals.add(t); return t; };
  w.clearInterval = t => { intervals.delete(t); stop(t); };
  const units = w.BFX_ENGINE.site.units;
  const all = w.Document.prototype.querySelectorAll;
  let scans = 0;
  w.Document.prototype.querySelectorAll = function (sel) { if (sel === units) scans++; return all.call(this, sel); };
  w.eval(fs.readFileSync(path.join(root, 'src/content/main.js'), 'utf8'));
  await new Promise(r => setTimeout(r, 400));
  ok('a page opened in the background is still scanned at once', scans >= 1 && doc.getElementById('u-ad').hasAttribute('data-bfx-hidden-by'), scans + ' scans');
  scans = 0;
  const ticker = doc.body.appendChild(doc.createElement('span'));
  const busy = every(() => { ticker.textContent = String(Math.random()); }, 20);
  await new Promise(r => setTimeout(r, 4000));
  ok('one that keeps changing is scanned ever more seldom', scans >= 1 && scans <= 4, scans + ' scans in 4 s');
  ok('its address is not looked at every second', intervals.size === 0, intervals.size + ' intervals');
  const ad = doc.getElementById('u-ad').cloneNode(true);
  ad.id = 'u-ad-behind';
  ad.removeAttribute('data-bfx-hidden-by');
  doc.getElementById('u-ad').after(ad);
  await new Promise(r => setTimeout(r, 30));
  show(true);
  await new Promise(r => setTimeout(r, 40));
  ok('shown, it is caught up on the next frame', ad.hasAttribute('data-bfx-hidden-by'));
  ok('and the address is watched again', intervals.size === 1, intervals.size + ' intervals');
  show(false);
  scans = 0;
  await new Promise(r => setTimeout(r, 350));
  ok('sent behind again, it settles anew', scans === 1, scans + ' scans');
  w.BFX_ENGINE.refresh();
  scans = 0;
  await new Promise(r => setTimeout(r, 350));
  ok('a settings change there is taken in at once, however long the wait had grown', scans === 1, scans + ' scans');
  stop(busy);
  intervals.forEach(stop);
  w.Document.prototype.querySelectorAll = all;
}

/* The tab title is read in a background tab too, and by an observer of its
 * own: a Twitch channel, where the count is all there is to do, had its whole
 * page (a chat, a player) watched for it. */
console.log('\nthe count in the tab title');
{
  const w = boot('<!doctype html><html><head><title>(2) Alice - Twitch</title></head><body><div id="chat"></div></body></html>', 'https://www.twitch.tv/alice');
  const doc = w.document;
  let whole = 0;
  const { observe } = w.MutationObserver.prototype;
  w.MutationObserver.prototype.observe = function (target, what) {
    if (target === doc.documentElement && what.subtree) whole++;
    return observe.call(this, target, what);
  };
  w.BFX_ENGINE.apply(w.BFX_STORE.merge({ sites: { twitch: { presets: { badges: true }, keywords: { enabled: false, terms: [] } } } }));
  await frame();
  ok('it goes at once', doc.title === 'Alice - Twitch', doc.title);
  ok('the page itself is not watched for it', whole === 0);
  Object.defineProperty(doc, 'hidden', { configurable: true, get: () => true });
  await new Promise(r => setTimeout(r, 150));   // past the moment kept between two
  doc.title = '(3) Alice - Twitch';
  await new Promise(r => setTimeout(r, 20));
  ok('one that comes in a background tab goes at once', doc.title === 'Alice - Twitch', doc.title);
  /* Some pages put their own title back at each change. */
  let sets = 0;
  const own = new w.MutationObserver(() => { if (doc.title === 'Alice - Twitch') { sets++; doc.title = '(4) Alice - Twitch'; } });
  own.observe(doc.head, { childList: true, subtree: true, characterData: true });
  doc.title = '(4) Alice - Twitch';
  await new Promise(r => setTimeout(r, 500));
  own.disconnect();
  ok('a page that insists is answered a few times a second, not for ever at once', sets > 0 && sets <= 10, sets + ' times');
  await new Promise(r => setTimeout(r, 150));
  doc.title = '(5) Alice';
  doc.querySelector('title').remove();
  doc.head.append(Object.assign(doc.createElement('title'), { textContent: '(6) Bob - Twitch' }));
  await new Promise(r => setTimeout(r, 150));
  ok('a new title element is watched as well', doc.title === 'Bob - Twitch', doc.title);
  w.BFX_ENGINE.apply(w.BFX_STORE.merge({ enabled: false }));
  doc.title = '(7) Bob - Twitch';
  await new Promise(r => setTimeout(r, 150));
  ok('paused, it stays', doc.title === '(7) Bob - Twitch', doc.title);
}

/* A page that never stops changing (a video's progress, a live chat) was
 * scanned every frame, each scan with document-wide queries. */
console.log('\na page that keeps changing');
{
  const w = boot(fs.readFileSync(path.join(__dirname, 'fixtures/feed.html'), 'utf8'));
  const doc = w.document;
  w.BFX_ENGINE.apply(w.BFX_STORE.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  await new Promise(r => setTimeout(r, 200));
  const units = w.BFX_ENGINE.site.units;
  const all = w.Document.prototype.querySelectorAll;
  let scans = 0;
  w.Document.prototype.querySelectorAll = function (sel) { if (sel === units) scans++; return all.call(this, sel); };
  const ticker = doc.body.appendChild(doc.createElement('span'));
  const late = doc.getElementById('u-organic').cloneNode(true);
  late.id = 'late-kw';
  late.setAttribute('aria-posinset', '99');
  for (let i = 0; i < 40; i++) {
    ticker.textContent = String(i);
    if (i === 20) doc.getElementById('u-organic').after(late), late.append(' buy crypto');
    await new Promise(r => setTimeout(r, 16));
  }
  await new Promise(r => setTimeout(r, 150));
  w.Document.prototype.querySelectorAll = all;
  ok(`changes every frame for ${40 * 16} ms are looked at a few times, not every frame: ${scans} scans`, scans <= 15, scans + ' scans');
  ok('…and a post that came meanwhile is still judged', late.getAttribute('data-bfx-hidden-by') === 'keyword', 'got ' + late.getAttribute('data-bfx-hidden-by'));
  await new Promise(r => setTimeout(r, 200));
  const quiet = late.cloneNode(true);
  quiet.id = 'quiet-kw';
  quiet.setAttribute('aria-posinset', '100');
  late.after(quiet);
  await frame();
  ok('once the page is quiet again, a new post is judged on the next frame', quiet.getAttribute('data-bfx-hidden-by') === 'keyword',
    'got ' + quiet.getAttribute('data-bfx-hidden-by'));
}

/* ------------------------------------------------------- late labels -- */
console.log('\nlate labels');
BFX_ENGINE.apply(BFX_STORE.merge(null));
await frame();
const lateSection = window.document.createElement('div');
lateSection.innerHTML = '<div><h3 id="late-label"></h3></div><div id="late-ad">another advert</div>';
window.document.querySelector('[role="complementary"]').appendChild(lateSection);
await frame();
$('late-label').textContent = 'Sponsored';
await frame();
ok('a sidebar label filled in after it appeared is still caught', $('late-ad').closest('[data-bfx-hidden-by]') !== null);

/* ------------------------------------------------------ placeholders -- */
console.log('\nplaceholders');
BFX_ENGINE.apply(Object.assign({}, everything, { placeholders: true }));
await frame();
const sheet = window.document.getElementById('bfx-style').textContent;
ok('placeholder styles are emitted', sheet.includes('[data-bfx-hidden-by][data-bfx-note]::before'));
/* The bar is in the page, where the site's scripts can read it: it says a
 * word was blocked, never which. */
ok('a word-blocked post leaves a placeholder that says why, without the word',
  $('u-kw').getAttribute('data-bfx-note') === 'Hidden · Blocked word' &&
  !/crypto|give/i.test($('u-kw').getAttribute('data-bfx-note')), $('u-kw').getAttribute('data-bfx-note'));
ok('a text-rule post names its rule',
  /Suggested posts/.test($('u-sug').getAttribute('data-bfx-note') || ''));
ok('ads leave no placeholder', !$('u-ad').hasAttribute('data-bfx-note'));
$('u-kw').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
ok('clicking the placeholder shows the post', !$('u-kw').hasAttribute('data-bfx-hidden-by'));
BFX_ENGINE.apply(Object.assign({}, everything, { placeholders: true }));
await frame();
ok('and it stays shown after settings change', !$('u-kw').hasAttribute('data-bfx-hidden-by'));
BFX_ENGINE.apply(everything);
await frame();
ok('with placeholders off, posts are simply gone', !$('u-sug').hasAttribute('data-bfx-note') &&
  $('u-sug').hasAttribute('data-bfx-hidden-by') && !window.document.getElementById('bfx-style').textContent.includes('[data-bfx-hidden-by][data-bfx-note]'));

/* ------------------------------------------------------------ backup -- */
console.log('\nbackup');
const mine = BFX_STORE.merge({
  presets: { stories: true, sponsored: false },
  custom: [{ id: 'k1', selector: '[aria-label="Marketplace"]', label: 'Marketplace', scope: 'all',
    path: '/marketplace/', enabled: true, createdAt: 1700000000000 }],
  keywords: { enabled: true, terms: ['crypto'] },
  placeholders: true
});
const restored = BFX_STORE.fromBackup(JSON.parse(JSON.stringify(BFX_STORE.toBackup(mine))));
ok('a backup restores to the same settings', JSON.stringify(restored) === JSON.stringify(mine));
let threw = null;
try { BFX_STORE.fromBackup({ hello: 'world' }); } catch (e) { threw = e.message; }
ok('a file that is not a backup is refused', threw === 'Not a backup', threw);
const cleaned = BFX_STORE.fromBackup({
  presets: { stories: 'yes', feed: true },
  custom: [{ selector: 'div}body{color:red' }, { selector: 'a[href^="/x"]', scope: 'weird' }, null],
  keywords: { enabled: 1, terms: ['ok', 7, ' '] }
});
const cleanedFb = cleaned.sites.facebook;
ok('non-boolean switches are ignored', cleanedFb.presets.stories === undefined && cleanedFb.presets.feed === true);
ok('picked rules with invalid selectors are dropped', cleanedFb.custom.length === 1 && cleanedFb.custom[0].scope === 'all');
ok('words are cleaned', JSON.stringify(cleaned.keywords) === JSON.stringify({ enabled: false, terms: ['ok'] }));
/* A space at the end of a picked selector made its rule "x :not(#bfx-z)":
 * everything inside x, not x. */
const spaced = BFX_STORE.fromBackup({ sites: { facebook: { custom: [{ selector: ' [aria-label="Marketplace"]\n' }] } } });
ok('a picked rule\'s selector is trimmed on import', spaced.sites.facebook.custom[0].selector === '[aria-label="Marketplace"]',
  JSON.stringify(spaced.sites.facebook.custom[0].selector));
BFX_ENGINE.apply(BFX_STORE.merge({ sites: { facebook: { custom: [{ id: 'sp', selector: '[aria-label="Marketplace"] ', enabled: true, scope: 'all' }] } } }));
ok('…and one stored with the space still hides the thing itself, not what is inside it',
  backgrounds.get(window).sheets.join('\n') === '[aria-label="Marketplace"]:not(#bfx-z){display:none !important}', backgrounds.get(window).sheets.join('\n'));

/* ------------------------------------------------------------ picker -- */
console.log('\npicker selector generation');
function check(label, el, expect) {
  const built = BFX_PICKER.selectorFor(el);
  const list = window.document.querySelectorAll(built.selector);
  ok(label + ' → ' + built.selector,
    built.valid && Array.prototype.includes.call(list, el) && (!expect || expect.test(built.selector)) &&
      !/bfx-/.test(built.selector),
    'invalid or unexpected');
}
check('stories tray', window.document.querySelector('[data-pagelet="Stories"]'), /data-pagelet/);
check('marketplace link', window.document.querySelector('a[aria-label="Marketplace"]'), /aria-label/);
check('notifications button', window.document.querySelector('[aria-label="Notifications"]'), /aria-label/);
check('badge span (no attributes of its own)', window.document.querySelector('[aria-label="Notifications"] span'));
check('sidebar advert', $('side-ad'));

/* A link keyed by its path took every path that starts the same: /sam
 * hid /samsung. */
{
  const links = window.document.createElement('nav');
  links.innerHTML = '<a href="/sam">Sam</a><a href="/sam/photos">Photos</a><a href="/sam?ref=feed">Again</a>' +
    '<a href="/sam#top">Top</a><a href="/samsung">Samsung</a><a href="/sam.page">Other</a>';
  window.document.body.appendChild(links);
  const sam = BFX_PICKER.selectorFor(links.firstChild).broad;
  const hit = Array.from(window.document.querySelectorAll(sam)).map(a => a.getAttribute('href'));
  ok('a link\'s path means that page and the ones under it, not every path that starts the same → ' + sam,
    hit.join() === '/sam,/sam/photos,/sam?ref=feed,/sam#top', hit.join());
  links.remove();
}

const feedPost = $('u-ok');
const built = BFX_PICKER.selectorFor(feedPost);
ok('feed post gets a selector anchored on its pagelet', /FeedUnit/.test(built.selector), built.selector);

/* ------------------------------------------------------------ sites -- */
console.log('\nsites and settings');
const groupMemory = BFX_STORE.merge({ sites: { facebook: { remembered: { Feed: ['reels', 7, ''], Ads: 'nope', Chat: [] } } } });
ok('a group\'s remembered switches are kept, and nothing else is', JSON.stringify(groupMemory.sites.facebook.remembered) === '{"Feed":["reels"]}',
  JSON.stringify(groupMemory.sites.facebook.remembered));
ok('every site starts with nothing remembered', JSON.stringify(BFX_STORE.merge(null).sites.reddit.remembered) === '{}');
const memoryBack = BFX_STORE.fromBackup(JSON.parse(JSON.stringify(BFX_STORE.toBackup(groupMemory))));
ok('a backup keeps what a group remembers', memoryBack.sites.facebook.remembered.Feed[0] === 'reels');
const popupSource = fs.readFileSync(path.join(root, 'src/popup/popup.js'), 'utf8');
const noArt = [];
BFX_SITES.available().forEach(p => {
  ['on', 'off'].forEach(state => {
    if (!fs.existsSync(path.join(root, 'src/popup/sites', p.id + '-' + state + '.svg'))) noArt.push(p.id + '-' + state);
  });
  p.groups.forEach(g => { if (popupSource.indexOf("'" + g + "':") === -1) noArt.push(p.id + ' group ' + g); });
});
ok('every site has both icons and every group has its symbol', noArt.length === 0, noArt.join(', '));
ok('hostnames map to their site', BFX_SITES.forHost('www.facebook.com') === 'facebook' &&
  BFX_SITES.forHost('old.reddit.com') === 'reddit' && BFX_SITES.forHost('x.com') === 'x' &&
  BFX_SITES.forHost('mobile.twitter.com') === 'x' && BFX_SITES.forHost('www.twitch.tv') === 'twitch');
ok('lookalike hosts do not', BFX_SITES.forHost('notfacebook.com') === null && BFX_SITES.forHost('example.com') === null &&
  BFX_SITES.forUrl('chrome://extensions/') === null);
/* Facebook's other subdomains are other apps (Ads Manager, Business Suite,
 * the developer pages), whose cards say "Ad" and "Sponsored" too. */
const fbHosts = ['facebook.com', 'www.facebook.com', 'web.facebook.com', 'm.facebook.com', 'messenger.com', 'www.messenger.com'];
const notFb = ['adsmanager.facebook.com', 'business.facebook.com', 'developers.facebook.com', 'l.facebook.com'];
ok('the Facebook rules run on Facebook and Messenger, and on none of Facebook\'s other apps',
  fbHosts.every(h => BFX_SITES.forHost(h) === 'facebook') && notFb.every(h => BFX_SITES.forHost(h) === null),
  fbHosts.concat(notFb).map(h => h + '=' + BFX_SITES.forHost(h)).join(' '));
/* Facebook in a language of its own address, and its older phone hosts. */
const fbMore = ['vi-vn.facebook.com', 'en-gb.facebook.com', 'pt-br.facebook.com', 'mbasic.facebook.com', 'touch.facebook.com', 'mobile.facebook.com'];
const notFbMore = ['ads-manager.facebook.com', 'vi-vn.business.facebook.com', 'vi-vnx.facebook.com'];
ok('…and on Facebook in another language or on an older phone address',
  fbMore.every(h => BFX_SITES.forHost(h) === 'facebook') && notFbMore.every(h => BFX_SITES.forHost(h) === null),
  fbMore.concat(notFbMore).map(h => h + '=' + BFX_SITES.forHost(h)).join(' '));
const old = BFX_STORE.merge({ enabled: true, presets: { stories: true, sponsored: false }, custom: [{ id: 'o1', selector: '#x', scope: 'all' }] });
ok('settings from before other sites move to Facebook',
  old.sites.facebook.presets.stories === true && old.sites.facebook.presets.sponsored === false &&
  old.sites.facebook.custom.length === 1 && !('presets' in old) && !('custom' in old));
ok('Facebook defaults still apply underneath', old.sites.facebook.presets.reels === true);
ok('every site has a slot, even before its rules exist', BFX_SITES.list.every(x => old.sites[x.id]));
const offHere = BFX_STORE.merge(null);
offHere.sites.facebook.enabled = false;
ok('a site switched off is paused, the rest are not',
  BFX_STORE.view(offHere, 'facebook').enabled === false && BFX_STORE.view(offHere, 'reddit').enabled === true);
BFX_ENGINE.apply(offHere);
ok('with Facebook switched off its pages get no rules',
  window.document.getElementById('bfx-style').textContent.split('\n').every(l => l.startsWith('[data-bfx-hidden-by]')));
const legacy = BFX_STORE.fromBackup({ app: 'BlockFB', version: 1, settings: { presets: { stories: true }, custom: [], keywords: { enabled: true, terms: ['x'] } } });
ok('an old BlockFB backup restores into Facebook', legacy.sites.facebook.presets.stories === true && legacy.keywords.terms[0] === 'x');
for (const app of ['XrnSocial', 'BlockDistractXrn']) {
  const renamed = BFX_STORE.fromBackup(Object.assign(BFX_STORE.toBackup(mine), { app }));
  ok('a backup saved as ' + app + ' restores the same settings', JSON.stringify(renamed) === JSON.stringify(mine));
}
/* A file from the last xrnsocial (2.0.6), written out as its Download backup
 * wrote it rather than made by today's toBackup(). In Zen the rename is a new
 * add-on id with empty storage, and this file is how the settings get across. */
ok('a new backup is marked as xrnsoc\'s', BFX_STORE.toBackup(mine).app === 'xrnsoc');
const xrnsocialFile = `{
  "app": "xrnsocial",
  "version": 2,
  "exportedAt": "2026-11-20T09:14:03.512Z",
  "settings": {
    "enabled": true,
    "placeholders": true,
    "keywords": { "enabled": true, "terms": ["giveaway", "/crypto|nft/i"] },
    "sites": {
      "facebook": { "enabled": true, "presets": { "sponsored": true, "reels": false }, "custom": [], "remembered": { "Feed": ["reels"] } },
      "reddit": { "enabled": false, "presets": { "promoted": true, "recommended": true }, "remembered": {}, "custom": [
        { "id": "c1", "selector": "shreddit-post[subreddit-prefixed-name=\\"r/cats\\"]", "label": "Posts from r/cats",
          "scope": "path", "path": "/r/all/", "enabled": false, "createdAt": 1763600000000 }
      ] }
    }
  }
}`;
let fromXrnsocial = null;
try { fromXrnsocial = BFX_STORE.fromBackup(JSON.parse(xrnsocialFile)); } catch (e) { fromXrnsocial = e.message; }
const oldReddit = fromXrnsocial && fromXrnsocial.sites ? fromXrnsocial.sites.reddit : {};
ok('a backup made by xrnsocial, before the rename, restores into xrnsoc',
  typeof fromXrnsocial === 'object' && fromXrnsocial.placeholders === true &&
  JSON.stringify(fromXrnsocial.keywords) === '{"enabled":true,"terms":["giveaway","/crypto|nft/i"]}' &&
  fromXrnsocial.sites.facebook.presets.reels === false && fromXrnsocial.sites.facebook.remembered.Feed[0] === 'reels' &&
  oldReddit.enabled === false && oldReddit.presets.recommended === true && oldReddit.custom.length === 1 &&
  oldReddit.custom[0].selector === 'shreddit-post[subreddit-prefixed-name="r/cats"]' &&
  oldReddit.custom[0].scope === 'path' && oldReddit.custom[0].path === '/r/all/' && oldReddit.custom[0].enabled === false,
  JSON.stringify(fromXrnsocial));
const v2 = BFX_STORE.fromBackup(BFX_STORE.toBackup(Object.assign(BFX_STORE.merge(null), { sites: { facebook: { enabled: false, presets: { feed: true }, custom: [] }, nowhere: { presets: { a: true } } } })));
ok('a new backup restores per site, and drops sites that do not exist', v2.sites.facebook.enabled === false &&
  v2.sites.facebook.presets.feed === true && !('nowhere' in v2.sites));
{
  const other = boot('<!doctype html><html><head></head><body><div aria-posinset="1">hello crypto</div></body></html>', 'https://example.com/');
  other.BFX_ENGINE.apply(other.BFX_STORE.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  ok('a site without rules is left completely alone', other.BFX_ENGINE.site === null &&
    !other.document.getElementById('bfx-style') && !other.document.querySelector('[data-bfx-hidden-by]'));
}

/* ------------------------------------------ facebook.com, October 2026 -- */
console.log('\nfacebook.com as of October 2026 (test/fixtures/feed.html)');
{
  const w = boot(fs.readFileSync(path.join(__dirname, 'fixtures/feed.html'), 'utf8'));
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id) && $$(id).getAttribute('data-bfx-hidden-by');
  const shown = id => !$$(id).closest('[data-bfx-hidden-by]');
  const S = w.BFX_STORE;

  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('an ordinary post survives the defaults', shown('u-organic'), 'hidden by ' + by('u-organic'));
  ok('an ad is caught by the word joiner in its header link', by('u-ad') === 'sponsored', 'got ' + by('u-ad'));
  ok('an ad is caught by a label reading "Ad"', by('u-ad-label') === 'sponsored', 'got ' + by('u-ad-label'));
  ok('an issue ad is caught by its "Sponsored" text', by('u-issue') === 'sponsored', 'got ' + by('u-issue'));
  ok('a post with Follow in its title is suggested', by('u-sug') === 'suggested', 'got ' + by('u-sug'));
  ok('a friend sharing a page post is not', shown('u-shared'), 'hidden by ' + by('u-shared'));
  ok('nor is a friend\'s post whose title opens "and 3 others" as a button', shown('u-others') && shown('u-others-vi'),
    'hidden by ' + by('u-others') + ' / ' + by('u-others-vi'));
  ok('a Join button in the title, in any language, still marks a group you are not in', by('u-join') === 'suggested', 'got ' + by('u-join'));
  ok('people you may know, in Vietnamese, is caught by its repeated buttons', by('u-pymk') === 'pymk', 'got ' + by('u-pymk'));
  ok('group suggestions under an unknown heading are caught too', by('u-groups') === 'pymk', 'got ' + by('u-groups'));
  ok('the Reels shelf goes as a whole', by('u-reels') === 'reels', 'got ' + by('u-reels'));
  ok('a phrase in the post body does not count as a header', shown('u-organic'));
  ok('a post opened in a dialog is never judged', shown('dialog-post'), 'hidden by ' + by('dialog-post'));
  ok('the whole red badge goes, not just its digits', by('badge') === 'badges', 'got ' + by('badge'));
  ok('the sidebar ad goes', $$('side-ad').closest('[data-bfx-hidden-by]') !== null);

  ok('a link that merely starts with a word joiner is not an ad', shown('u-pasted'), 'hidden by ' + by('u-pasted'));
  ok('Marketplace: the tile with a word-joiner label goes', by('mp-ad') === 'adSweep', 'got ' + by('mp-ad'));
  ok('Marketplace: the tile labelled "Ad" goes', by('mp-ad2') === 'adSweep', 'got ' + by('mp-ad2'));
  ok('Marketplace: the listings and the grid stay', shown('mp-1') && shown('mp-2') && shown('mp-grid'));

  /* An ad's label is matched whole, never as the start of a name, and a
   * post's title names its author. Ads leave no "show" bar, so a Page taken
   * for one would simply be gone. */
  const named = ['u-page-es', 'u-page-ru', 'u-page-ja'];
  ok('posts from a Page or group whose name starts with an ad word stay', named.every(shown),
    named.filter(id => !shown(id)).map(id => id + ' hidden by ' + by(id)).join(', '));
  ok('so does one from a group named the word itself: its title is no label', shown('u-page-word'), 'hidden by ' + by('u-page-word'));
  /* The picture link beside a post's title is labelled with the author's
   * name, so an aria-label is an ad's only when "Sponsored" is all of it. */
  ok('nor is a Page taken for an ad by the name on its picture link', shown('u-page-en'), 'hidden by ' + by('u-page-en'));
  ok('an ad labelled "Sponsored" by aria-label alone still goes', by('u-ad-aria') === 'sponsored', 'got ' + by('u-ad-aria'));
  const cards = ['g-ru', 'g-en', 'g-pt', 'g-ok'];
  ok('and their cards in a list of groups', cards.every(shown),
    cards.filter(id => !shown(id)).map(id => id + ' hidden by ' + by(id)).join(', '));
  /* The words the prefix used to cover, whole: the issue ad, labelled in each. */
  const labels = ['Patrocinado', 'Patrocinada', 'Sponsorisé', 'Sponsorizzata', 'Gesponsert', 'Gesponsord',
    'Publicidad', 'Publicidade', 'Sponsorowane', 'Реклама', '広告', 'Sponsored ·'];
  const relabelled = labels.map((word, i) => {
    const post = $$('u-issue').cloneNode(true);
    post.id = 'u-issue-' + i;
    post.setAttribute('aria-posinset', String(40 + i));
    post.querySelector(':scope > span[dir="auto"]').textContent = word;
    $$('feedbox').appendChild(w.document.createElement('div')).appendChild(post);
    return post;
  });
  await frame();
  const missed = relabelled.filter(post => post.getAttribute('data-bfx-hidden-by') !== 'sponsored');
  ok('an ad labelled in any of those languages still goes', !missed.length,
    'missed: ' + missed.map(post => post.querySelector(':scope > span[dir="auto"]').textContent).join(', '));
  relabelled.forEach(post => post.parentElement.remove());

  /* React rewrites className when it re-renders; that used to un-hide ads. */
  $$('u-ad').className = 'x1n2onr6 x1ja2u2z';
  ok('a class rewrite cannot un-hide anything', by('u-ad') === 'sponsored');
  $$('u-ad').removeAttribute('data-bfx-hidden-by');
  $$('feedbox').appendChild(w.document.createElement('div'));
  await frame();
  ok('a stripped marker is put back on the next scan', by('u-ad') === 'sponsored', 'got ' + by('u-ad'));
  $$('bfx-style').remove();
  $$('feedbox').appendChild(w.document.createElement('div'));
  await frame();
  ok('a removed stylesheet is put back', !!$$('bfx-style') && $$('bfx-style').textContent.includes('{display:none !important}'));

  $$('late-ref').setAttribute('aria-labelledby', 'lbl-ad');
  await frame();
  ok('an ad whose label is attached later is caught then', by('u-ad-late') === 'sponsored', 'got ' + by('u-ad-late'));

  $$('u-shell').innerHTML = '<h4><a role="link" href="/x">Late Page</a><div role="button"><span>Follow</span></div></h4>Filled in';
  await frame();
  ok('an empty shell is judged once Facebook fills it', by('u-shell') === 'suggested', 'got ' + by('u-shell'));

  const all = S.merge({ presets: Object.fromEntries(w.BFX_SITES.get('facebook').presets.map(r => [r.id, true])) });
  all.sites.facebook.presets.feed = false;
  w.BFX_ENGINE.apply(all);
  await frame();
  ok('the Like / Comment row is found by its button markers', by('bar') === 'postActions', 'got ' + by('bar'));
  ok('the post around it stays', !$$('u-organic').hasAttribute('data-bfx-hidden-by'));
  ok('comments in a dialog do not make the post look like a carousel', shown('dialog-post'), 'hidden by ' + by('dialog-post'));

  w.BFX_ENGINE.apply(S.merge({ presets: {}, keywords: { enabled: true, terms: ['Facebook', 'Online status', 'crypto'] } }));
  await frame();
  ok('word blocks ignore unseen text: the "Facebook" decoys and the avatar\'s online dot',
    shown('u-organic'), 'hidden by ' + by('u-organic'));
  ok('but still catch words people can read', by('u-kw') === 'keyword', 'got ' + by('u-kw'));

  w.BFX_ENGINE.apply(S.merge({ presets: { reactionsOnPosts: true } }));
  await frame();
  ok('a post shown because a friend was tagged is friend activity', by('u-tagged') === 'reactionsOnPosts', 'got ' + by('u-tagged'));

  /* jsdom cannot play media, so the switch is checked through the event it
   * listens for and the pause() it answers with. */
  const video = $$('video');
  let pauses = 0;
  video.pause = () => { pauses++; };
  const autoplay = () => video.dispatchEvent(new w.Event('play'));
  w.BFX_ENGINE.apply(S.merge({ presets: { noAutoplay: true } }));
  autoplay();
  ok('a video that starts by itself is paused', pauses === 1, pauses + ' pauses');
  video.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true }));
  video.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  autoplay();
  ok('a press the page made up first is no click: still paused', pauses === 2, pauses + ' pauses');
  userEvent(video, new w.MouseEvent('pointerdown', { bubbles: true }));
  autoplay();
  ok('one started by a click plays on', pauses === 2, pauses + ' pauses');
  /* Seconds go by on this page's clock without waiting for them. */
  const realNow = w.Date.now;
  let skew = 0;
  w.Date.now = () => realNow.call(w.Date) + skew;
  skew += 3000;
  autoplay();
  ok('…and plays on when its site stops and restarts it later (an ad break, a player rebuilt)', pauses === 2, pauses + ' pauses');
  const emptied = () => video.dispatchEvent(new w.Event('emptied'));
  emptied();
  skew += 3000;
  autoplay();
  ok('…until it is given a new source: then it is another video', pauses === 3, pauses + ' pauses');
  const box = video.getBoundingClientRect();
  userEvent(video, new w.MouseEvent('click', { bubbles: true, clientX: box.left + 1, clientY: box.top + 1 }));
  skew += 3000;
  autoplay();
  ok('a click on the video that the site answers seconds later still started it', pauses === 3, pauses + ' pauses');
  emptied();
  userEvent(w.document.body, new w.MouseEvent('click', { bubbles: true, clientX: box.right + 500, clientY: box.bottom + 500 }));
  skew += 3000;
  autoplay();
  ok('…a click somewhere else on the page did not', pauses === 4, pauses + ' pauses');
  emptied();
  userEvent(w.document.body, new w.KeyboardEvent('keydown', { bubbles: true, key: 'k' }));
  autoplay();
  ok('k, a play key, counts as a click', pauses === 4, pauses + ' pauses');
  emptied();
  skew += 3000;
  const field = w.document.body.appendChild(w.document.createElement('input'));
  userEvent(field, new w.KeyboardEvent('keydown', { bubbles: true, key: 'k' }));
  autoplay();
  ok('…but not a k typed into a box', pauses === 5, pauses + ' pauses');
  field.remove();
  w.Date.now = realNow;
  w.BFX_ENGINE.apply(S.merge({ presets: { noAutoplay: false } }));
  pauses = 0;
  await new Promise(r => setTimeout(r, 1600));
  autoplay();
  ok('with the switch off, nothing is paused', pauses === 0, pauses + ' pauses');

  const pick = el => {
    const b = w.BFX_PICKER.selectorFor(el);
    return Object.assign(b, { hits: Array.prototype.includes.call(w.document.querySelectorAll(b.selector), el) });
  };
  const post = pick($$('u-organic'));
  ok('picking a post means every post from its author → ' + post.selector,
    post.hits && post.author === 'Dana Example' && /aria-posinset/.test(post.selector));
  ok('and that rule leaves other authors alone',
    !Array.prototype.includes.call(w.document.querySelectorAll(post.selector), $$('u-shared')));
  const tray = pick($$('stories'));
  ok('the Stories tray is picked by its focus target → ' + tray.selector, tray.hits && /data-focus-target/.test(tray.selector));
  const heading = pick(w.document.querySelector('#contacts h3'));
  ok('Facebook\'s html-* classes are never used → ' + heading.selector, heading.hits && !/html-/.test(heading.selector));

  w.BFX_ENGINE.apply(S.merge({ presets: { feed: true }, placeholders: true, keywords: { enabled: true, terms: ['Lovely day'] } }));
  await frame();
  ok('the feed switch still hides the feed when its first post is hidden by another rule',
    by('feedbox') === 'feed', 'got ' + by('feedbox'));

  w.BFX_ENGINE.apply(S.merge({ presets: { feed: true } }));
  await frame();
  ok('the feed switch hides the box around every post and the loading skeleton',
    by('feedbox') === 'feed' && $$('loading').closest('[data-bfx-hidden-by]') !== null, 'got ' + by('feedbox'));
}

/* --------------------------------------------- facebook.com/messages -- */
console.log('\nfacebook.com/messages, the chats messenger.com sends you to (test/fixtures/facebook-messages.html)');
{
  const m = boot(fs.readFileSync(path.join(__dirname, 'fixtures/facebook-messages.html'), 'utf8'), 'https://www.facebook.com/messages/t/111/');
  const $$ = id => m.document.getElementById(id);
  const hidden = () => Array.from(m.document.querySelectorAll('[data-bfx-hidden-by]')).map(e => (e.id || e.localName) + ':' + e.getAttribute('data-bfx-hidden-by'));
  const cssHides = id => m.document.getElementById('bfx-style').textContent.split('\n').some(line => {
    const sel = line.slice(0, line.lastIndexOf('{'));
    try { return /display:none/.test(line) && $$(id).matches(sel); } catch (e) { return false; }
  });
  m.BFX_ENGINE.apply(m.BFX_STORE.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  ok('in a chat, a reel a friend sent stays', !cssHides('m-reel-link'));
  ok('…and so does a message that is only "Ad" or "Sponsored"', !hidden().length, hidden().join());
  m.history.pushState(null, '', '/');
  m.BFX_ENGINE.route();
  await frame();
  ok('back on the feed, links to reels go again', cssHides('m-reel-link'));
  m.history.pushState(null, '', '/messages/t/111/');
  m.BFX_ENGINE.route();
  await frame();
  ok('…and in the chat again they stay', !cssHides('m-reel-link'));
}

/* ---------------------------------------------- reddit.com, October 2026 -- */
console.log('\nreddit.com as of October 2026 (test/fixtures/reddit.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/reddit.html'), 'utf8');
  /* jsdom leaves declarative shadow roots as inert templates; attach them
   * the way Chrome's parser does. */
  const withShadows = w => {
    w.document.querySelectorAll('template[shadowrootmode]').forEach(t => {
      const host = t.parentElement;
      if (!host.shadowRoot) host.attachShadow({ mode: 'open' }).appendChild(t.content.cloneNode(true));
      t.remove();
    });
    return w;
  };
  const w = withShadows(boot(html, 'https://www.reddit.com/'));
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id) && $$(id).getAttribute('data-bfx-hidden-by');
  const shown = id => !$$(id).closest('[data-bfx-hidden-by]');
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  const reddit = presets => S.merge({ sites: { reddit: { presets } } });

  ok('reddit.com runs the Reddit rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'reddit');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('feed ads are hidden by their own element, with the line after them',
    sheet().includes('shreddit-ad-post:not(#bfx-z){display:none') && sheet().includes('shreddit-ad-post + hr:not(#bfx-z){display:none'));
  ok('sidebar and comment-thread ads are hidden', sheet().includes('shreddit-sidebar-ad:not(#bfx-z){') &&
    sheet().includes('shreddit-comments-page-ad:not(#bfx-z){') && sheet().includes('shreddit-comment-tree-ad:not(#bfx-z){'));
  ok('a post from a community you have not joined is hidden on Home', by('a-rec') === 'recommended', 'got ' + by('a-rec'));
  ok('a post from a community you joined stays', shown('a-sub'));
  ok('the line after a hidden post goes with it',
    sheet().includes('[data-bfx-hidden-by]:not([data-bfx-note]) + hr:not(#bfx-z){display:none'));
  ok('the tab title count is stripped', w.document.title === 'Reddit - The heart of the internet', w.document.title);
  const counts = w.BFX_ENGINE.stats().presets;
  ok('the popup counts an ad once, not its line, and skips empty slots',
    counts.promoted.count === 1 && counts.relatedCommunities.count === 1 && counts.recommended.count === 1, JSON.stringify(counts));

  w.BFX_ENGINE.apply(reddit({ counts: true, postActions: false }));
  await frame();
  const style = host => host.shadowRoot.querySelector('style[data-bfx]');
  ok('counts are hidden inside the post\'s shadow root', !!style($$('t3_sub')) && /faceplate-number/.test(style($$('t3_sub')).textContent));
  ok('and inside each comment\'s action row', !!style($$('row')) && /faceplate-number/.test(style($$('row')).textContent));
  w.BFX_ENGINE.apply(reddit({ counts: false, postActions: true }));
  await frame();
  ok('switching counts off clears them; the action bar switch writes its own', /rpl-action-bar \{/.test(style($$('t3_sub')).textContent) &&
    !/faceplate-number/.test(style($$('t3_sub')).textContent) && style($$('row')).textContent === '');

  w.BFX_ENGINE.apply(S.merge({ sites: { reddit: { presets: { recommended: false } } }, keywords: { enabled: true, terms: ['crypto', 'Facebook', 'Upvote'] } }));
  await frame();
  ok('word blocks work on Reddit posts', by('a-kw') === 'keyword', 'got ' + by('a-kw'));
  ok('and skip screen-reader-only text', shown('a-sub'), 'hidden by ' + by('a-sub'));

  const pick = w.BFX_PICKER.selectorFor($$('a-sub'));
  ok('picking a post means every post from its community → ' + pick.selector, pick.author === 'r/cats' && pick.valid &&
    !Array.prototype.includes.call(w.document.querySelectorAll(pick.selector), $$('a-rec')));

  const title = w.BFX_PICKER.selectorFor(w.document.querySelector('#t3_sub > [slot="title"]'));
  ok('picking part of a post names the part: ' + title.selector, title.selector === 'shreddit-post > [slot="title"]');
  const tree = w.BFX_PICKER.selectorFor($$('comment-tree'));
  ok('picking a custom element uses its tag, not its id or classes: ' + tree.selector, tree.selector === 'shreddit-comment-tree');
  const recent = w.BFX_PICKER.selectorFor($$('related'));
  ok('a generic wrapper is keyed on what it holds, without the build hash: ' + recent.selector,
    recent.selector === 'faceplate-partial[name^="RelatedCommunityRecommendations_"]');
  $$('media-sub').className = 'relative block';
  const img = w.BFX_PICKER.selectorFor($$('media-sub'));
  ok('Reddit\'s utility classes are never used: ' + img.selector, !/\.relative|\.block/.test(img.selector));

  /* Reddit's videos sit in the player's shadow root, where "play" from the
   * video never reaches the document. */
  const shadowVideo = $$('player').shadowRoot.querySelector('video');
  let paused = 0;
  shadowVideo.pause = () => { paused++; };
  w.BFX_ENGINE.apply(reddit({ noAutoplay: true }));
  await frame();
  shadowVideo.dispatchEvent(new w.Event('play'));
  ok('a video inside the player\'s shadow root that starts by itself is paused', paused === 1, paused + ' pauses');
  userEvent(shadowVideo, new w.MouseEvent('pointerdown', { bubbles: true, composed: true }));
  shadowVideo.dispatchEvent(new w.Event('play'));
  ok('…and one started by a click plays on', paused === 1, paused + ' pauses');
  w.BFX_ENGINE.apply(reddit({ noAutoplay: false }));
  await new Promise(r => setTimeout(r, 1600));
  shadowVideo.dispatchEvent(new w.Event('play'));
  ok('…and with the switch off nothing is paused', paused === 1, paused + ' pauses');

  const popular = withShadows(boot(html, 'https://www.reddit.com/r/popular/'));
  popular.BFX_ENGINE.apply(popular.BFX_STORE.merge(null));
  await frame();
  ok('recommended posts are left alone off the home feed', !popular.document.getElementById('a-rec').hasAttribute('data-bfx-hidden-by'));
  const out = withShadows(boot(html.replace(/ user-logged-in/g, ''), 'https://www.reddit.com/'));
  out.BFX_ENGINE.apply(out.BFX_STORE.merge(null));
  await frame();
  const post = (n, more) => `<article id="p${n}" data-h="300"><shreddit-post id="t3_p${n}" view-context="AggregateFeed" user-logged-in ${more}><a slot="title">Post ${n}</a></shreddit-post></article><hr>`;
  const feedOf = async posts => {
    const page = boot(`<!doctype html><body><shreddit-feed>${posts.join('')}</shreddit-feed>`, 'https://www.reddit.com/');
    page.BFX_ENGINE.apply(page.BFX_STORE.merge(null));
    await frame();
    return Array.from(page.document.querySelectorAll('article')).filter(a => !a.hasAttribute('data-bfx-hidden-by')).map(a => a.id).join();
  };
  const renamed = await feedOf(Array.from({ length: 20 }, (_, i) => post(i, 'is-member')));
  ok('should Reddit rename the mark of a joined community, Home goes on after a dozen posts', renamed === 'p12,p13,p14,p15,p16,p17,p18,p19', renamed || 'every post is hidden');
  const many = await feedOf(Array.from({ length: 20 }, (_, i) => post(i, i === 5 ? 'is-subscribed' : '')));
  ok('…and with a joined community among them, every other post goes, however many', many === 'p5', many);
  ok('signed out, nothing counts as recommended', !out.document.getElementById('a-rec').hasAttribute('data-bfx-hidden-by'));
}

/* ------------------------------------------------------ x.com, October 2026 -- */
console.log('\nx.com as of October 2026 (test/fixtures/x.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/x.html'), 'utf8');
  const w = boot(html, 'https://x.com/home');
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id) && $$(id).getAttribute('data-bfx-hidden-by');
  const shown = id => !$$(id).closest('[data-bfx-hidden-by]');
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  const xs = presets => S.merge({ sites: { x: { presets } } });
  const ids = w.BFX_SITES.get('x').presets.map(r => r.id);
  const only = list => { const p = {}; ids.forEach(k => { p[k] = list.includes(k); }); return xs(p); };

  ok('x.com runs the X rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'x');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('an ad is hidden by its impression pixels', sheet().includes('[data-testid="cellInnerDiv"]:has([data-testid="top-impression-pixel"]):not(#bfx-z){display:none') && by('cell-ad') === 'promoted', 'got ' + by('cell-ad'));
  ok('an ad with no pixels is caught by its "Ad" label', by('cell-adlabel') === 'promoted', 'got ' + by('cell-adlabel'));
  ok('who-to-follow rows go: heading, user cells and "Show more"',
    by('cell-wtf-head') === 'whoToFollow' && by('cell-wtf-user') === 'whoToFollow' && by('cell-wtf-more') === 'whoToFollow');
  ok('the right column\'s Premium card and suggestions go as whole blocks', by('blk-premium') === 'premiumUpsell' && by('blk-wtf') === 'whoToFollow');
  ok('a promoted trend is hidden by its icon; ordinary trends stay', sheet().includes('[data-testid="trend"]:has(path[d^="M19.498 3h-15c-1.381"])') && !by('trend-plain'));
  ok('ordinary posts, reposts, quotes and the search box stay',
    ['cell-plain', 'cell-repost', 'cell-pinned', 'cell-video', 'cell-quote', 'cell-kw', 'blk-search', 'blk-trends', 'blk-news'].every(shown));
  ok('the tab title count is stripped', w.document.title === 'Home / X', w.document.title);

  w.BFX_ENGINE.apply(only(['reposts']));
  await frame();
  ok('reposts: the repost goes, a pinned post with another context line stays', by('cell-repost') === 'reposts' && shown('cell-pinned'));
  w.BFX_ENGINE.apply(only(['media']));
  await frame();
  ok('media: the whole picture box goes, the text and buttons stay', by('media-box') === 'media' && shown('text-plain') && shown('bar-plain'));
  w.BFX_ENGINE.apply(only(['composer']));
  await frame();
  ok('the post box goes as one block, the tabs and timeline stay', by('composer-block') === 'composer' && shown('timeline') && shown('tab-foryou'));
  w.BFX_ENGINE.apply(only(['trends', 'news', 'sidebarSearch']));
  await frame();
  ok('trends, news and search go as their blocks, the rest of the column stays',
    by('blk-trends') === 'trends' && by('blk-news') === 'news' && by('blk-search') === 'sidebarSearch' && shown('blk-wtf') && shown('blk-footer'));
  let clicked = 0;
  $$('tab-following').addEventListener('click', e => { e.preventDefault(); clicked++; });
  w.BFX_ENGINE.apply(only(['following']));
  await frame();
  w.BFX_ENGINE.apply(only(['following', 'reposts']));
  await frame();
  ok('"Open Home on Following" clicks Following once per arrival, not on every change', clicked === 1, clicked + ' clicks');
  const counts = (w.BFX_ENGINE.apply(S.merge(null)), await frame(), w.BFX_ENGINE.stats().presets);
  ok('the popup counts each ad once, and who to follow as its 3 rows plus the sidebar block', counts.promoted.count === 2 && counts.whoToFollow.count === 4 && !('following' in counts), JSON.stringify(counts));

  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  ok('word blocks work on X posts', by('cell-kw') === 'keyword', 'got ' + by('cell-kw'));

  const pick = w.BFX_PICKER.selectorFor($$('cell-plain'));
  const hits = Array.from(w.document.querySelectorAll(pick.selector)).map(e => e.id);
  ok('picking a post means posts from that account, not quotes of it → ' + pick.selector,
    pick.author === '@alice' && hits.join() === 'cell-plain', hits.join());
  const region = w.BFX_PICKER.selectorFor(w.document.querySelector('#blk-trends section'));
  ok('picking the trends list never yields a rule that also hides the timeline: ' + region.selector,
    !Array.prototype.includes.call(w.document.querySelectorAll(region.selector), $$('timeline')));

  const opened = boot(html, 'https://x.com/alice/status/111');
  opened.BFX_ENGINE.apply(opened.BFX_STORE.merge({ sites: { x: { presets: { verifiedReplies: true } } } }));
  await frame();
  const obi = id => opened.document.getElementById(id).getAttribute('data-bfx-hidden-by');
  ok('under an opened post, a reply from a verified account goes; the post itself stays',
    obi('cell-video') === 'verifiedReplies' && !obi('cell-plain'), obi('cell-video') + ' / ' + obi('cell-plain'));
  const lists = boot(html, 'https://x.com/alice/following');
  lists.BFX_ENGINE.apply(lists.BFX_STORE.merge(null));
  await frame();
  ok('user cells on a following list are the content, not suggestions', !lists.document.getElementById('cell-wtf-user').hasAttribute('data-bfx-hidden-by'));
  /* Other pages that are lists of accounts showed empty. */
  const cellOn = async url => {
    const page = boot(html, url);
    page.BFX_ENGINE.apply(page.BFX_STORE.merge(null));
    await frame();
    return page.document.getElementById('cell-wtf-user').getAttribute('data-bfx-hidden-by');
  };
  const listUrls = ['/alice/status/111/retweets', '/alice/status/111/likes', '/alice/status/111/quotes',
    '/hashtag/cats?f=user', '/search?q=cats&f=user', '/acme/affiliates'];
  const emptied = [];
  for (const u of listUrls) if (await cellOn('https://x.com' + u)) emptied.push(u);
  ok('…nor on who reposted, liked or quoted a post, a hashtag\'s or a search\'s People tab, or an organisation\'s affiliates',
    !emptied.length, emptied.join(' '));
  ok('…while a hashtag\'s posts and a profile\'s likes still lose the suggestions',
    await cellOn('https://x.com/hashtag/cats') === 'whoToFollow' && await cellOn('https://x.com/alice/likes') === 'whoToFollow');

  /* A row that can't be judged yet (a heading whose accounts have not come)
   * is looked at again for 40 scans. The count was kept for the row's whole
   * life, so after a settings change one that had used its scans was judged
   * at first sight, before its accounts came, and stayed. */
  const later = boot(html, 'https://x.com/home');
  const doc = later.document;
  const cell = (id, inner) => Object.assign(doc.createElement('div'), { id, innerHTML: inner });
  const head = cell('late-head', '<div><h2 role="heading"><span>More to follow</span></h2></div>');
  const rows = cell('late-rows', '');
  [head, rows].forEach(c => c.setAttribute('data-testid', 'cellInnerDiv'));
  doc.getElementById('cell-wtf-more').after(head, rows);
  later.BFX_ENGINE.apply(later.BFX_STORE.merge(null));
  for (let i = 0; i < 45; i++) {
    later.BFX_ENGINE.scan();
    await new Promise(r => later.requestAnimationFrame(() => setTimeout(r, 0)));
  }
  later.BFX_ENGINE.apply(later.BFX_STORE.merge({ sites: { x: { presets: { reposts: true } } } }));
  await frame();
  rows.innerHTML = '<div><div data-testid="UserCell"><a href="/hal">Hal</a><button>Follow</button></div></div>';
  await frame();
  await frame();
  ok('after a settings change, a row that used its scans before gets them again', head.getAttribute('data-bfx-hidden-by') === 'whoToFollow',
    'got ' + head.getAttribute('data-bfx-hidden-by'));
}

/* ----------------------------------------------- linkedin.com, October 2026 -- */
console.log('\nlinkedin.com as of October 2026 (test/fixtures/linkedin.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/linkedin.html'), 'utf8');
  const w = boot(html, 'https://www.linkedin.com/feed/');
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id) && $$(id).getAttribute('data-bfx-hidden-by');
  const shown = id => !$$(id).closest('[data-bfx-hidden-by]');
  const S = w.BFX_STORE;
  const ids = w.BFX_SITES.get('linkedin').presets.map(r => r.id);
  const only = list => { const p = {}; ids.forEach(k => { p[k] = list.includes(k); }); return S.merge({ sites: { linkedin: { presets: p } } }); };

  ok('linkedin.com runs the LinkedIn rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'linkedin');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('a promoted post goes by its label', by('item-ad') === 'promoted', 'got ' + by('item-ad'));
  /* The label can arrive by changing a text node that was already there. */
  const late = $$('item-plain').cloneNode(true);
  late.id = 'item-late';
  late.querySelectorAll('[id]').forEach(e => e.removeAttribute('id'));
  const slot = Array.from(late.querySelectorAll('p span')).find(e => /2h/.test(e.textContent));
  slot.firstChild.nodeValue = '';
  $$('feed').appendChild(late);
  await frame(); await frame();
  ok('a post judged before its label arrives is looked at again', !late.hasAttribute('data-bfx-hidden-by'));
  slot.firstChild.nodeValue = 'Promoted';
  await frame(); await frame();
  ok('…when the label is written into the text that was already there', late.getAttribute('data-bfx-hidden-by') === 'promoted',
    'got ' + late.getAttribute('data-bfx-hidden-by'));
  late.remove();
  ok('the label is matched in other languages too', by('item-ad-de') === 'promoted', 'got ' + by('item-ad-de'));
  /* Every line of the header was read, the name and the headline too. */
  ok('a page called "AD" is not an ad', shown('item-name-ad'), 'hidden by ' + by('item-name-ad'));
  ok('nor is a member whose headline is "Reklam"', shown('item-headline-ad'), 'hidden by ' + by('item-headline-ad'));
  ok('a promoted card in the right column goes as its block', by('right-promo') === 'promoted' && shown('right-news'));
  ok('Premium in the left column goes as its block, the profile card stays', by('left-premium') === 'premiumUpsell' && shown('left-profile') && shown('left-stats'));
  const premiumCss = w.BFX_SITES.get('linkedin').presets.find(r => r.id === 'premiumUpsell').css;
  const premiumHides = id => premiumCss.some(sel => $$(id).matches(sel));
  ok('the Premium offer in the feed goes, a post linking to another site\'s /premium/ page stays',
    premiumHides('item-premium') && !premiumHides('item-premium-link'));
  ok('the unread badges go, and the tab title count', by('badge-msg') === 'badges' && by('badge-notif') === 'badges' && w.document.title === 'Feed | LinkedIn');
  ok('ordinary, suggested and activity posts stay by default', ['item-plain', 'item-suggested', 'item-activity', 'item-video', 'item-kw'].every(shown));

  w.BFX_ENGINE.apply(only(['suggested', 'activity']));
  await frame();
  ok('a Follow button in the header marks a post from someone you don\'t follow', by('item-suggested') === 'suggested' && shown('item-plain'));
  ok('an activity line above the author marks a post shown because of someone else', by('item-activity') === 'activity');
  w.BFX_ENGINE.apply(only(['postActions', 'counts', 'media']));
  await frame();
  /* These go by CSS: does a rule in the sheet match the element? */
  const cssHides = id => w.document.getElementById('bfx-style').textContent.split('\n').some(line => {
    const sel = line.slice(0, line.lastIndexOf('{'));
    try { return /display:none/.test(line) && $$(id).matches(sel); } catch (e) { return false; }
  });
  ok('the button row, the counts and the picture go as sections; header and text stay',
    cssHides('actions-plain') && cssHides('counts-plain') && cssHides('media-plain') &&
    !cssHides('head-plain') && !cssHides('text-plain'));
  ok('an event\'s picture, a section of its own, goes too', cssHides('event-media'));
  ok('where text and picture share a section, at any depth, only the picture goes',
    cssHides('ad-media-link') && !cssHides('ad-media-title') && !cssHides('ad-body'));
  ok('media never takes a header, an activity line or the author after it, whose pictures are people',
    !cssHides('activity-line') && !cssHides('activity-author') && !cssHides('head-plain'));
  w.BFX_ENGINE.apply(only(['news']));
  await frame();
  ok('LinkedIn News goes as its block, puzzles and footer stay', by('right-news') === 'news' && shown('right-games') && shown('right-footer'));
  const counts = (w.BFX_ENGINE.apply(S.merge(null)), await frame(), w.BFX_ENGINE.stats().presets);
  ok('the popup counts the ads, Premium and badges', counts.promoted.count >= 3 && counts.premiumUpsell.count >= 2 && counts.badges.count === 2, JSON.stringify(counts));

  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['crypto', 'feed'] } }));
  await frame();
  ok('word blocks work on LinkedIn posts', by('item-kw') === 'keyword', 'got ' + by('item-kw'));
  ok('and skip the hidden "Feed post" heading every post starts with', shown('item-plain'), 'hidden by ' + by('item-plain'));

  const pick = w.BFX_PICKER.selectorFor($$('item-activity'));
  ok('picking an activity post means posts from its author, not the one who reacted → ' + pick.author, pick.author === 'Dana Example');
  const pick2 = w.BFX_PICKER.selectorFor($$('item-plain'));
  ok('the author is named from the picture\'s label', pick2.author === 'Ana Example', pick2.author);
}

/* ------------------------------------- Facebook: "Sponsored", more languages -- */
console.log('\n"Sponsored" in the languages Facebook labels ads with');
{
  const words = ['Sponzorováno', 'Sponzorované', 'Sponsorizat', 'Commandité', 'May Sponsor', 'Hirdetés',
    'Χορηγούμενη', 'ממומן', 'مُموَّل', 'प्रायोजित', 'ได้รับการสนับสนุน', '赞助内容', '贊助'];
  const post = (id, n, title, line) => '<div><div aria-posinset="' + n + '" id="' + id + '" data-h="300">' +
    '<h4><a role="link" href="/page' + n + '">' + title + '</a></h4><div><span dir="auto">' + line + '</span></div>' +
    '<div data-ad-preview="message">Made-up post text</div></div></div>';
  const posts = words.map((word, i) => post('ad-' + i, 2 * i + 1, 'Shop ' + i, word) +
    post('page-' + i, 2 * i + 2, word + ' Club', word + ' Club · 2 h'));
  const w = boot('<!doctype html><html><body><div role="main"><div><div id="feedbox">' + posts.join('') +
    '<div role="progressbar" id="loading"></div></div></div></div></body></html>');
  w.BFX_ENGINE.apply(w.BFX_STORE.merge(null));
  await frame();
  const by = id => w.document.getElementById(id).getAttribute('data-bfx-hidden-by');
  const missed = words.filter((word, i) => by('ad-' + i) !== 'sponsored');
  ok('a post labelled "Sponsored" in each of them goes', !missed.length, 'missed: ' + missed.join(', '));
  const taken = words.filter((word, i) => by('page-' + i));
  ok('…and a Page whose name starts with the word keeps its posts', !taken.length, 'hidden: ' + taken.join(', '));
}

/* ------------------------------------------------ Facebook: Pause feed -- */
console.log('\nPause feed (test/fixtures/facebook-pause.html)');
{
  const w = boot(fs.readFileSync(path.join(__dirname, 'fixtures/facebook-pause.html'), 'utf8'));
  const $$ = id => w.document.getElementById(id);
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  const state = id => $$(id).hasAttribute('data-bfx-pause-bar') ? 'bar' : $$(id).hasAttribute('data-bfx-paused') ? 'waits' : 'shown';
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => 'w-' + (a + i));
  const all = (ids, want) => ids.every(id => state(id) === want);
  const states = ids => ids.map(id => id + ':' + state(id)).join(' ');
  const click = el => {
    const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev;
  };
  const pauseOn = S.merge({ sites: { facebook: { presets: { feedPause: true } } } });

  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('Pause feed is off by default: every post and the skeleton show', all(range(1, 24).concat('loading'), 'shown'));

  w.BFX_ENGINE.apply(pauseOn);
  await frame();
  ok('with it on, the first ten posts show, the ad among them not counted',
    all(range(1, 11), 'shown') && $$('p-3').getAttribute('data-bfx-hidden-by') === 'sponsored', states(range(1, 12)));
  ok('…the box after the tenth becomes the bar, and everything after it waits, the skeleton too',
    state('w-12') === 'bar' && all(range(13, 24).concat('loading'), 'waits'), states(range(11, 14).concat('loading')));
  ok('the bar reads "Paused · 10 more", and what waits is hidden by the sheet',
    sheet().includes('content:"Paused · 10 more"') && sheet().includes('[data-bfx-paused]:not(#bfx-z){display:none !important}'));
  const st = w.BFX_ENGINE.stats().presets.feedPause;
  ok('the popup counts the posts waiting', st && st.count === 12, JSON.stringify(st));

  /* Facebook empties posts that scroll away. */
  range(1, 5).forEach(id => { $$(id).firstElementChild.textContent = ''; });
  await frame();
  ok('posts Facebook empties after they scroll away still count: no more come in', state('w-12') === 'bar' && state('w-13') === 'waits');

  const first = click($$('w-12'));
  await frame();
  ok('clicking the bar lets ten more in', first.defaultPrevented && all(range(12, 21), 'shown') && state('w-22') === 'bar' &&
    all(['w-23', 'w-24', 'loading'], 'waits'), states(range(20, 24).concat('loading')));
  click($$('w-22'));
  await frame();
  ok('…and with fewer than ten left, nothing waits, and the skeleton fetches more', all(range(1, 24).concat('loading'), 'shown'));

  /* More posts arrive: they come before the skeleton. */
  for (let n = 25; n <= 34; n++) {
    const box = w.document.createElement('div');
    box.id = 'w-' + n;
    box.innerHTML = '<div aria-posinset="' + n + '"><h4><a role="link" href="/friend.' + n + '">Friend ' + n + '</a></h4>Post number ' + n + '</div>';
    $$('feedbox').insertBefore(box, $$('loading'));
  }
  await frame();
  ok('posts that arrive later are counted on from where it stopped',
    all(range(25, 31), 'shown') && state('w-32') === 'bar' && all(['w-33', 'w-34', 'loading'], 'waits'),
    states(range(30, 34).concat('loading')));

  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  const off = click($$('w-32'));
  ok('switched off, nothing is held back and a click on a post is the post\'s again',
    !sheet().includes('data-bfx-paused') && !sheet().includes('data-bfx-pause-bar') && !off.defaultPrevented);
}

/* The number of posts at a time is the person's (asked for 2026-11-26), and
 * it lives with the other settings. */
console.log('\nPause feed\'s number of posts');
{
  const S = BFX_STORE;
  const every = stored => S.merge({ sites: { facebook: { amounts: { feedPause: stored } } } }).sites.facebook.amounts.feedPause;
  ok('Pause feed takes a number, 3 to 50, 10 to start',
    JSON.stringify(BFX_PRESETS.find(r => r.id === 'feedPause').amount) === '{"min":3,"max":50,"value":10}');
  ok('…kept with Facebook\'s settings, 10 when nothing is stored, and no other site has one',
    S.merge(null).sites.facebook.amounts.feedPause === 10 && BFX_SITES.list.every(x => x.id === 'facebook' ||
      JSON.stringify(S.merge(null).sites[x.id].amounts) === '{}'));
  ok('a number stored is kept', every(25) === 25 && every(3) === 3 && every(50) === 50);
  const clamps = [[2, 3], [0, 3], [-7, 3], [51, 50], [1e9, 50], [12.6, 13], [3.2, 3]];
  ok('one out of range is taken as the nearest end, a fraction as the nearest whole number',
    clamps.every(([given, want]) => every(given) === want), clamps.map(([g]) => g + '→' + every(g)).join(' '));
  const junk = ['25', '', null, true, {}, [12], NaN, Infinity, undefined];
  ok('anything else stored reads as 10', junk.every(v => every(v) === 10), junk.map(v => String(v) + '→' + every(v)).join(' '));
  ok('…as do numbers stored as a list or as text',
    [S.merge({ sites: { facebook: { amounts: 'lots' } } }), S.merge({ sites: { facebook: { amounts: [30] } } })]
      .every(s => JSON.stringify(s.sites.facebook.amounts) === '{"feedPause":10}'));
  ok('a number for a switch that takes none is not kept',
    JSON.stringify(S.merge({ sites: { facebook: { amounts: { stories: 5 } } } }).sites.facebook.amounts) === '{"feedPause":10}');
  ok('a page runs on its site\'s numbers', S.view(S.merge({ sites: { facebook: { amounts: { feedPause: 7 } } } }), 'facebook').amounts.feedPause === 7);

  /* The service worker loads no site's rules, and writes the whole state
   * back when the pause shortcut flips it. */
  const worker = { self: {} };
  for (const file of ['src/common/sites.js', 'src/common/storage.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), worker);
  }
  const fromWorker = JSON.parse(JSON.stringify(worker.self.BFX_STORE.merge({ sites: { facebook: { amounts: { feedPause: 25, bad: 'x' } } } })));
  ok('the service worker, which has no site rules, keeps the number it stores back', fromWorker.sites.facebook.amounts.feedPause === 25 &&
    !('bad' in fromWorker.sites.facebook.amounts) && S.merge(fromWorker).sites.facebook.amounts.feedPause === 25,
    JSON.stringify(fromWorker.sites.facebook.amounts));
  const wide = JSON.parse(JSON.stringify(worker.self.BFX_STORE.merge({ sites: { facebook: { amounts: { feedPause: 99 } } } })));
  ok('…even one out of range, which the page reads as 50', wide.sites.facebook.amounts.feedPause === 99 && S.merge(wide).sites.facebook.amounts.feedPause === 50);

  const chosen = S.merge({ sites: { facebook: { presets: { feedPause: true }, amounts: { feedPause: 25 } } } });
  const back = S.fromBackup(JSON.parse(JSON.stringify(S.toBackup(chosen))));
  ok('a backup carries the number', JSON.stringify(back) === JSON.stringify(chosen) && back.sites.facebook.amounts.feedPause === 25);
  const edited = S.fromBackup({ app: 'xrnsoc', version: 2, settings: { sites: { facebook: { amounts: { feedPause: 80 } }, reddit: { amounts: { feedPause: 5 } } } } });
  ok('a hand-edited backup\'s number comes back in range, and only where a switch takes one',
    edited.sites.facebook.amounts.feedPause === 50 && JSON.stringify(edited.sites.reddit.amounts) === '{}');
  const before = S.fromBackup({ app: 'xrnsoc', version: 2, settings: { sites: { facebook: { presets: { feedPause: true } } } } });
  ok('a backup from before the number reads as 10', before.sites.facebook.amounts.feedPause === 10);

  /* The page, on the fixture of 24 posts with an ad third. */
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/facebook-pause.html'), 'utf8');
  const feedOf = w => {
    const $$ = id => w.document.getElementById(id);
    const state = id => $$(id).hasAttribute('data-bfx-pause-bar') ? 'bar' : $$(id).hasAttribute('data-bfx-paused') ? 'waits' : 'shown';
    return {
      state,
      all: (ids, want) => ids.every(id => state(id) === want),
      states: ids => ids.map(id => id + ':' + state(id)).join(' '),
      sheet: () => w.document.getElementById('bfx-style').textContent,
      click: id => $$(id).dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }))
    };
  };
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => 'w-' + (a + i));
  const set = (w, n) => w.BFX_STORE.merge({ sites: { facebook: { presets: { feedPause: true }, amounts: { feedPause: n } } } });

  const w = boot(html);
  const f = feedOf(w);
  w.BFX_ENGINE.apply(set(w, 5));
  await frame();
  ok('set to 5, five posts show, the ad not counted, then the bar, and the rest wait',
    f.all(range(1, 6), 'shown') && f.state('w-7') === 'bar' && f.all(range(8, 24).concat('loading'), 'waits'), f.states(range(5, 9)));
  ok('…and the bar reads "Paused · 5 more"', f.sheet().includes('content:"Paused · 5 more"') && !f.sheet().includes('10 more'));
  f.click('w-7');
  await frame();
  ok('a click lets five more in', f.all(range(7, 11), 'shown') && f.state('w-12') === 'bar' && f.state('w-13') === 'waits', f.states(range(10, 14)));
  w.BFX_ENGINE.apply(set(w, 12));
  await frame();
  ok('raised to 12 on the open tab, the posts since the last click become twelve, and the bar says 12',
    f.all(range(12, 18), 'shown') && f.state('w-19') === 'bar' && f.all(range(20, 24).concat('loading'), 'waits') &&
    f.sheet().includes('content:"Paused · 12 more"'), f.states(range(17, 21)));
  w.BFX_ENGINE.apply(set(w, 3));
  await frame();
  ok('lowered to 3, no post already showing goes', f.all(range(1, 18), 'shown') && f.state('w-19') === 'bar' &&
    f.sheet().includes('content:"Paused · 3 more"'), f.states(range(17, 21)));
  f.click('w-19');
  await frame();
  ok('…and the next click lets three in', f.all(range(19, 21), 'shown') && f.state('w-22') === 'bar' &&
    f.all(['w-23', 'w-24', 'loading'], 'waits'), f.states(range(20, 24)));

  /* Settings reach a page through merge(); one handed a number past it is
   * still kept in range there. */
  const w2 = boot(html);
  const g = feedOf(w2);
  const raw = n => { const s = set(w2, 10); s.sites.facebook.amounts.feedPause = n; return s; };
  w2.BFX_ENGINE.apply(raw(1));
  await frame();
  ok('a page handed 1 pauses after 3', g.all(range(1, 4), 'shown') && g.state('w-5') === 'bar' && g.sheet().includes('content:"Paused · 3 more"'),
    g.states(range(3, 6)));
  w2.BFX_ENGINE.apply(raw('many'));
  await frame();
  ok('…handed text, after 10', g.state('w-12') === 'bar' && g.all(range(1, 11), 'shown') && g.sheet().includes('content:"Paused · 10 more"'),
    g.states(range(10, 13)));
  w2.BFX_ENGINE.apply(raw(1000));
  await frame();
  ok('…and handed 1000, after 50: all 24 here show', g.all(range(1, 24).concat('loading'), 'shown') && g.sheet().includes('content:"Paused · 50 more"'),
    g.states(range(22, 24).concat('loading')));
}

/* ---------------------------------------------- instagram.com, October 2026 -- */
console.log('\ninstagram.com as of October 2026 (test/fixtures/instagram.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/instagram.html'), 'utf8');
  const w = boot(html, 'https://www.instagram.com/');
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id) && $$(id).getAttribute('data-bfx-hidden-by');
  const shown = id => !$$(id).closest('[data-bfx-hidden-by]');
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  const ids = w.BFX_SITES.get('instagram').presets.map(r => r.id);
  const only = list => { const p = {}; ids.forEach(k => { p[k] = list.includes(k); }); return S.merge({ sites: { instagram: { presets: p } } }); };

  ok('instagram.com runs the Instagram rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'instagram');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('an ad goes: no time, an "Ad" label and a redirect link', by('a-ad') === 'sponsored', 'got ' + by('a-ad'));
  ok('an ad with a label in another language still goes: it has no time', by('a-ad-quiet') === 'sponsored', 'got ' + by('a-ad-quiet'));
  ok('a post still loading is left alone until it has a name in its header', shown('a-loading'));
  const undated = boot(html.replace(/<time[^>]*>([^<]*)<\/time>/g, '<span>$1</span>'), 'https://www.instagram.com/');
  undated.BFX_ENGINE.apply(S.merge(null));
  await frame();
  const why = id => undated.document.getElementById(id).getAttribute('data-bfx-hidden-by');
  ok('should Instagram drop the times it prints, the posts stay and an ad still goes by its label',
    ['a-plain', 'a-suggested', 'a-video', 'a-kw'].every(id => !why(id)) && why('a-ad') === 'sponsored',
    ['a-plain', 'a-suggested', 'a-video', 'a-kw', 'a-ad'].map(id => id + ':' + why(id)).join());
  ok('recommended reels are hidden by default in the feed, with the Reels menu item', by('a-reel') === 'reels' && sheet().includes('a[href="/reels/"]:not(#bfx-z){display:none'), 'got ' + by('a-reel'));
  ok('ordinary and suggested posts stay by default', ['a-plain', 'a-suggested', 'a-video', 'a-kw'].every(shown));
  ok('the Messages badge goes, and the tab title count', by('badge') === 'badges' && w.document.title === 'Instagram');
  ok('accounts suggested to follow go by default, between the posts and in the right column',
    by('feed-suggestions') === 'suggestedAccounts' && by('right-suggestions') === 'suggestedAccounts',
    'got ' + by('feed-suggestions') + ', ' + by('right-suggestions'));
  ok('…and only those boxes: the posts, your own account row and the footer stay',
    ['a-plain', 'a-suggested', 'posts', 'me-row', 'right-footer', 'right-column'].every(shown));
  const ig = path => w.BFX_ENGINE.redirectFor(S.merge(null), { hostname: 'www.instagram.com', pathname: path });
  ok('with Reels on, the Reels tab sends you to the feed', ig('/reels/') === '/' && ig('/reels') === '/');
  ok('…but a single reel, from a message or a link, still opens', ig('/reels/CCC/') === null && ig('/reel/CCC/') === null && ig('/reels/audio/123/') === null);
  ok('the home feed opens as For you by default', ig('/') === null);
  const following = S.merge({ sites: { instagram: { presets: { followingFeed: true } } } });
  const igf = (pathname, search) => w.BFX_ENGINE.redirectFor(following, { hostname: 'www.instagram.com', pathname, search });
  ok('with Following feed on, the home feed is sent to Following, from no variant or from For you',
    igf('/', '') === '/?variant=following' && igf('/', '?variant=home') === '/?variant=following', igf('/', '') + ' ' + igf('/', '?variant=home'));
  ok('…keeping the rest of the address', igf('/', '?hl=en') === '/?hl=en&variant=following', igf('/', '?hl=en'));
  ok('…and leaves Following, Favorites and every other page as they are',
    igf('/', '?variant=following') === null && igf('/', '?variant=favorites') === null && igf('/alice_example/', '') === null && igf('/p/AAA/', '') === null);
  ok('…and the Reels tab lands straight on Following', igf('/reels/', '') === '/?variant=following');
  ok('…but not while paused', w.BFX_ENGINE.redirectFor(S.merge({ enabled: false, sites: { instagram: { presets: { followingFeed: true } } } }),
    { hostname: 'www.instagram.com', pathname: '/', search: '' }) === null);

  /* Explore: the grid on /explore/ goes, a search box above it stays. */
  const exploreHtml = fs.readFileSync(path.join(__dirname, 'fixtures/instagram-explore.html'), 'utf8');
  const exploreOn = S.merge({ sites: { instagram: { presets: { explore: true } } } });
  const ex = boot(exploreHtml, 'https://www.instagram.com/explore/');
  const exBy = id => ex.document.getElementById(id).getAttribute('data-bfx-hidden-by');
  const exShown = id => !ex.document.getElementById(id).closest('[data-bfx-hidden-by]');
  ex.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('Explore is off by default: the grid stays', exShown('explore-grid'));
  ex.BFX_ENGINE.apply(exploreOn);
  await frame();
  ok('with Explore on, the grid on /explore/ goes and the search box above it stays',
    exBy('explore-grid') === 'explore' && exShown('search-box'), 'got ' + exBy('explore-grid') + ', ' + exBy('explore-page'));
  ok('…and the menu entry labelled Explore goes with it',
    ex.document.getElementById('bfx-style').textContent.includes('a[href="/explore/"]:has(svg[aria-label="Explore"])'));
  ex.history.pushState(null, '', '/explore/tags/cats/');
  ex.BFX_ENGINE.route();
  await frame();
  ok('moving on to a tag page in the page brings its grid back', exShown('explore-grid'), 'hidden by ' + exBy('explore-grid'));
  ex.history.pushState(null, '', '/explore/');
  ex.BFX_ENGINE.route();
  await frame();
  ok('…and back on /explore/ it goes again', exBy('explore-grid') === 'explore');
  const exNoSearch = boot(exploreHtml.replace(/<div id="search-box"[^]*?<\/div>/, ''), 'https://www.instagram.com/explore');
  exNoSearch.BFX_ENGINE.apply(exploreOn);
  await frame();
  ok('with no search box on the page, everything around the grid goes',
    exNoSearch.document.getElementById('explore-page').getAttribute('data-bfx-hidden-by') === 'explore');
  const exTag = boot(exploreHtml, 'https://www.instagram.com/explore/tags/cats/');
  exTag.BFX_ENGINE.apply(exploreOn);
  await frame();
  ok('a tag page opened directly keeps its grid', !exTag.document.getElementById('explore-grid').closest('[data-bfx-hidden-by]'));
  w.BFX_ENGINE.apply(exploreOn);
  await frame();
  ok('on the home feed, Explore hides no post', ['a-plain', 'a-suggested', 'posts'].every(shown));
  const dm = boot(html, 'https://www.instagram.com/direct/t/123/');
  dm.BFX_ENGINE.apply(dm.BFX_STORE.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  const dmHidden = Array.from(dm.document.querySelectorAll('article[data-bfx-hidden-by], article [data-bfx-hidden-by]'));
  ok('in messages nothing is hidden: a reel or a word someone sent you is yours to see', !dmHidden.length,
    dmHidden.map(e => e.id + ':' + e.getAttribute('data-bfx-hidden-by')).join());
  ok('nor are accounts someone suggests there', !dm.document.querySelector('[data-bfx-hidden-by="suggestedAccounts"]'));

  w.BFX_ENGINE.apply(only(['suggested']));
  await frame();
  ok('a text-only Follow button in the header marks a post from an account you don\'t follow',
    by('a-suggested') === 'suggested' && shown('a-plain') && shown('a-reel'));
  w.BFX_ENGINE.apply(only(['stories', 'rightSidebar']));
  await frame();
  ok('the stories tray and the right column go as whole blocks, the posts stay',
    by('stories') === 'stories' && by('right-column') === 'rightSidebar' && shown('posts'));
  ok('the accounts suggested between the posts are not taken for the right column', shown('feed-suggestions'));
  w.BFX_ENGINE.apply(only([]));
  await frame();
  ok('with Suggested accounts off, both boxes are back', shown('feed-suggestions') && shown('right-suggestions'));
  const counts = (w.BFX_ENGINE.apply(S.merge(null)), await frame(), w.BFX_ENGINE.stats().presets);
  ok('the popup counts the two ads and the reel', counts.sponsored.count === 2 && counts.reels.count >= 1, JSON.stringify(counts));
  ok('…and the two boxes of suggested accounts', counts.suggestedAccounts && counts.suggestedAccounts.count === 2, JSON.stringify(counts.suggestedAccounts));

  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  ok('word blocks work on Instagram posts', by('a-kw') === 'keyword', 'got ' + by('a-kw'));

  const pick = w.BFX_PICKER.selectorFor($$('a-plain'));
  const hits = Array.from(w.document.querySelectorAll(pick.selector)).map(e => e.id);
  ok('picking a post means posts from that account, not posts mentioning it → ' + pick.author,
    pick.author === '@alice_example' && hits.join() === 'a-plain', hits.join());
  const save = w.BFX_PICKER.selectorFor(w.document.querySelector('#actions-plain svg[aria-label="Save"]').closest('[role="button"]'));
  ok('a button with only an icon is named by the icon: ' + save.selector, /:has\(svg\[aria-label="Save"\]\)/.test(save.selector));
}

/* ------------------------------------------------- twitch.tv, October 2026 -- */
console.log('\ntwitch.tv as of October 2026 (test/fixtures/twitch.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/twitch.html'), 'utf8');
  const w = boot(html, 'https://www.twitch.tv/');
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id) && $$(id).getAttribute('data-bfx-hidden-by');
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;

  ok('twitch.tv runs the Twitch rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'twitch');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('the front page ad and the display ad are hidden by default',
    sheet().includes('[data-a-target="frontpage-headliner"]:not(#bfx-z){display:none') && sheet().includes('[data-test-selector="sda-wrapper"]:not(#bfx-z){display:none'));
  ok('recommended channels go as their side nav group; followed channels stay',
    sheet().includes('[data-test-selector="side-nav"] [role="group"]:has([data-test-selector="recommended-channel"])') &&
    !sheet().includes('followed-channel'));
  ok('the tab title count is stripped', w.document.title === 'Twitch', w.document.title);

  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['crypto', 'racing'] } }));
  await frame();
  ok('word blocks work on stream cards and side nav entries', by('card-kw') === 'keyword' && by('side-bob') === 'keyword' && !by('card-dana'),
    [by('card-kw'), by('side-bob'), by('card-dana')].join());

  const pick = w.BFX_PICKER.selectorFor($$('card-dana'));
  ok('picking a stream card means that channel, wherever it is listed → ' + pick.author, pick.author === 'dana_tv' && pick.valid);
  const side = w.BFX_PICKER.selectorFor($$('side-alice'));
  ok('…and a side nav entry too', side.author === 'alice_tv' && w.document.querySelectorAll(side.selector).length === 1);
  const title = w.BFX_PICKER.selectorFor(w.document.querySelector('[data-a-target="stream-title"]'));
  ok('the picker uses Twitch\'s own hooks: ' + title.selector, title.selector === '[data-a-target="stream-title"]');
  const line = w.BFX_PICKER.selectorFor($$('line'));
  ok('and its BEM classes, never generated ones: ' + line.selector, !/sc-|^[A-Za-z]{6}$/.test(line.selector));
}

/* --------------------------------------------- tiktok.com, October 2026 -- */
console.log('\ntiktok.com as of October 2026, signed out (test/fixtures/tiktok.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/tiktok.html'), 'utf8');
  const w = boot(html, 'https://www.tiktok.com/foryou');
  const $$ = id => w.document.getElementById(id);
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  ok('tiktok.com runs the TikTok rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'tiktok');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('TikTok\'s own promotions are hidden by default', sheet().includes('[data-e2e="capcut-tag"]:not(#bfx-z){display:none') &&
    sheet().includes('[data-e2e="top-right-action-bar-get-coin"]:not(#bfx-z){display:none'));
  /* By December 2026 "Get coins" had moved from the top bar into the menu's
   * utilities, where the top bar's hook found nothing. */
  const upsells = w.BFX_SITES.get('tiktok').presets.find(r => r.id === 'upsells').css;
  const offers = id => upsells.some(sel => $$(id).matches(sel));
  ok('…the coins offer in the menu too, and nothing else there', offers('coins-side') && !offers('get-app') && !offers('nav-profile'));
  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  ok('word blocks work on video descriptions', $$('v-kw').getAttribute('data-bfx-hidden-by') === 'keyword' && !$$('v-1').hasAttribute('data-bfx-hidden-by'));
  const pick = w.BFX_PICKER.selectorFor($$('v-1'));
  const hits = Array.from(w.document.querySelectorAll(pick.selector)).map(e => e.id);
  ok('picking a video means that account, not one whose name starts the same → ' + pick.author, pick.author === '@gina_example' && hits.join() === 'v-1', hits.join());
}
{
  /* The newer player (December 2026): each article holds only the player,
   * whose poster's alt is the description; the overlay names the video in
   * view. */
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/tiktok-player.html'), 'utf8');
  const w = boot(html, 'https://www.tiktok.com/foryou');
  const $$ = id => w.document.getElementById(id);
  const by = id => $$(id).getAttribute('data-bfx-hidden-by');
  w.BFX_ENGINE.apply(w.BFX_STORE.merge({ keywords: { enabled: true, terms: ['crypto'] } }));
  await frame();
  ok('in the newer player, word blocks read the description on the poster', by('one-column-item-1') === 'keyword',
    'got ' + by('one-column-item-1'));
  ok('…and leave the other videos and the overlay alone', !by('one-column-item-0') && !$$('overlay').closest('[data-bfx-hidden-by]'));
  w.BFX_ENGINE.apply(w.BFX_STORE.merge({ keywords: { enabled: true, terms: ['gina'] } }));
  await frame();
  ok('…the poster only: an author named in the overlay hides no video by its name', !by('one-column-item-0') && !by('one-column-item-1'));
  const counts = w.BFX_SITES.get('tiktok').presets.find(r => r.id === 'counts').css;
  ok('Counts still finds the numbers in the overlay', counts.some(sel => $$('ov-likes').matches(sel)));
  const music = w.BFX_SITES.get('tiktok').presets.find(r => r.id === 'music').css;
  ok('Sound links finds the overlay\'s sound link, not its hashtags', music.some(sel => $$('ov-music').matches(sel)) &&
    !music.some(sel => w.document.querySelector('a[href="/tag/stretch"]').matches(sel)));
}

/* ---------------------------------------------- pixiv.net, November 2026 -- */
console.log('\npixiv.net as of November 2026, both apps (test/fixtures/pixiv.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/pixiv.html'), 'utf8');
  const w = boot(html, 'https://www.pixiv.net/en/artworks/1001');
  const $$ = id => w.document.getElementById(id);
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  ok('pixiv.net runs the pixiv rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'pixiv');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('ad frames and the phone app\'s ad boxes are hidden by default',
    sheet().includes('iframe[data-uid]') && sheet().includes('.ad-frame-container') && sheet().includes('.ad-frame-headerbidding'));
  ok('Premium offers too; related works stay until asked for',
    sheet().includes('a[href^="/premium/lead/lp/"]') && !sheet().includes('gtm-illust-recommend-zone'));
  ok('.ad-overlay-hide-area holds the recommendations: no ad rule names it', !sheet().includes('ad-overlay-hide-area'));
  const pack = w.BFX_SITES.get('pixiv');
  const ads = pack.presets.find(r => r.id === 'ads').css;
  const hits = id => ads.some(sel => { try { return $$(id).matches(sel); } catch (e) { return false; } });
  ok('every box that only holds an ad goes with it',
    ['top-slot', 'side-pr', 'foot-box', 'side-slot', 'p-native', 'p-sticky'].every(hits), ['top-slot', 'side-pr', 'foot-box', 'side-slot', 'p-native', 'p-sticky'].filter(id => !hits(id)).join());
  ok('a user\'s page, whose third box up also holds the page, never does',
    !['user-page', 'user-name-row', 'p-related', 'p-text'].some(hits), ['user-page', 'user-name-row', 'p-related', 'p-text'].filter(hits).join());

  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['giveaway'] } }));
  await frame();
  ok('word blocks work on a work\'s title', $$('work-2').getAttribute('data-bfx-hidden-by') === 'keyword' && !$$('work-1').hasAttribute('data-bfx-hidden-by'));
  const pick = w.BFX_PICKER.selectorFor($$('work-1'));
  const picked = Array.from(w.document.querySelectorAll(pick.selector)).map(e => e.id);
  ok('picking a work means that artist, not one whose id ends the same → ' + pick.author, pick.author === 'Ren Example' && picked.join() === 'work-1', picked.join());
  const phone = w.BFX_PICKER.selectorFor($$('p-text').querySelector('p'));
  ok('the picker never uses a generated class: ' + phone.selector, !/\.sc-/.test(phone.selector));
}

/* -------------------------------------------- mangadex.org, November 2026 -- */
console.log('\nmangadex.org as of November 2026 (test/fixtures/mangadex.html)');
{
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/mangadex.html'), 'utf8');
  const w = boot(html, 'https://mangadex.org/');
  const $$ = id => w.document.getElementById(id);
  const S = w.BFX_STORE;
  const sheet = () => w.document.getElementById('bfx-style').textContent;
  ok('mangadex.org runs the MangaDex rules', w.BFX_ENGINE.site && w.BFX_ENGINE.site.id === 'mangadex');
  w.BFX_ENGINE.apply(S.merge(null));
  await frame();
  ok('banner ads and the Advertise link are hidden by default',
    sheet().includes('img[src^="/temp/"]') && sheet().includes('#section-link-_advertise'));
  ok('home sections stay until asked for', !sheet().includes('/titles/recommended'));
  const pack = w.BFX_SITES.get('mangadex');
  const css = id => pack.presets.find(r => r.id === id).css;
  const by = (id, el) => css(id).some(sel => $$(el).matches(sel));
  ok('the ad\'s box goes with it, image or video, whichever partner it is', by('banners', 'ad-box') && by('banners', 'ad-video-box'));
  ok('a section goes by the link to its full list, not by language',
    by('recommended', 'sec-recommended') && by('selfPublished', 'sec-self') && by('seasonal', 'sec-seasonal') && by('recentlyAdded', 'sec-recent'));
  ok('…and never the side menu, which links to the same lists', !by('recentlyAdded', 'section-Titles') && !by('recentlyAdded', 'section-link-_titles_recent'));
  ok('Latest Updates has no switch that could take it', !['recommended', 'selfPublished', 'seasonal', 'recentlyAdded', 'popular', 'banners'].some(id => by(id, 'sec-latest')));

  w.BFX_ENGINE.apply(S.merge({ keywords: { enabled: true, terms: ['giveaway'] } }));
  await frame();
  ok('word blocks work on a title in a list', $$('feed-2').getAttribute('data-bfx-hidden-by') === 'keyword' && !$$('feed-1').hasAttribute('data-bfx-hidden-by'));
  const pick = w.BFX_PICKER.selectorFor($$('card-1'));
  const picked = Array.from(w.document.querySelectorAll(pick.selector)).map(e => e.id);
  ok('picking a card means that title → ' + pick.author, pick.author === 'Lantern Street' && picked.join() === 'card-1', picked.join());
  const row = w.BFX_PICKER.selectorFor($$('hrow-1'));
  const rows = Array.from(w.document.querySelectorAll(row.selector)).map(e => e.id);
  ok('a home row means that title too, never its place in the list → ' + row.author, row.author === 'Harbour Lights' && rows.join() === 'hrow-1', rows.join());
}

console.log('\ncolours');
{
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const lum = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const tile = read('icons/icon-16.svg').match(/<rect [^>]*fill="(#[0-9A-Fa-f]{6})"/)[1].toLowerCase();
  const popup = read('src/popup/popup.css');
  const [light, dark] = popup.split('@media (prefers-color-scheme: dark)');
  const token = (css, name) => (css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})')) || [])[1];
  ok('the popup\'s pink is the icon\'s', token(light, 'accent') === tile, token(light, 'accent') + ' vs ' + tile);
  // Every rule that puts white text on a colour, in the popup, the options page and the picker.
  const whiteOn = [];
  for (const file of ['src/popup/popup.css', 'src/options/options.css', 'src/content/content.css']) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(^|;)\s*color:\s*#fff(fff)?\s*(;|$)/.test(body)) continue;
      const bg = (body.match(/background:\s*(#[0-9a-fA-F]{6}|var\(--[\w-]+\))/) || [])[1];
      if (!bg) continue;
      const hex = bg.startsWith('var(') ? token(css, bg.slice(6, -1)) : bg;
      if (hex) whiteOn.push([file + ' ' + sel.trim(), hex.toLowerCase()]);
    }
  }
  ok('white text sits on a pink in the popup, the options page and the picker', whiteOn.length >= 6, whiteOn.length);
  for (const [where, hex] of whiteOn) ok('white text on ' + where + ' reaches 4.5:1', contrast('#ffffff', hex) >= 4.5, hex + ' ' + contrast('#ffffff', hex).toFixed(2));
  for (const [scheme, css, base] of [['light', light, light], ['dark', dark, light]]) {
    const text = token(css, 'accent-text');
    for (const surface of ['bg', 'surface']) {
      const behind = token(css, surface) || token(base, surface);
      ok('pink text reaches 4.5:1 on the ' + scheme + ' --' + surface, contrast(text, behind) >= 4.5, text + ' on ' + behind + ' ' + contrast(text, behind).toFixed(2));
    }
  }
}

console.log('\nicons');
{
  // Every size a browser may draw, in both the manifest's "icons" and the toolbar button's
  // "action.default_icon", each file that size, and the tile reaching the edges of its canvas.
  // Chromium picks the next size up for its slot and scales it down; on Android the toolbar slot
  // is 20 dp, 55 px on a 2.75x phone. scripts/icons.sh renders the files.
  const zlib = require('zlib');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const SIZES = ['16', '24', '32', '48', '64', '96', '128', '256'];
  // A PNG's width, height and the alpha at (x, y): 8-bit RGBA, not interlaced (rsvg-convert's).
  const png = buf => {
    const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
    if (buf.toString('latin1', 1, 4) !== 'PNG' || buf[24] !== 8 || buf[25] !== 6 || buf[28] !== 0) return null;
    const idat = [];
    for (let at = 8; at < buf.length;) {
      const len = buf.readUInt32BE(at);
      if (buf.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len));
      at += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * 4;
    const px = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      for (let i = 0; i < stride; i++) {
        const v = raw[y * (stride + 1) + 1 + i];
        const a = i >= 4 ? px[y * stride + i - 4] : 0;
        const b = y ? px[(y - 1) * stride + i] : 0;
        const c = i >= 4 && y ? px[(y - 1) * stride + i - 4] : 0;
        const p = a + b - c;
        const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
        px[y * stride + i] = (v + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
      }
    }
    return { width, height, alpha: (x, y) => px[y * stride + x * 4 + 3] };
  };
  ok('"icons" names every size from 16 to 256', JSON.stringify(Object.keys(manifest.icons)) === JSON.stringify(SIZES), Object.keys(manifest.icons).join());
  ok('the toolbar button has the same set', JSON.stringify(manifest.action.default_icon) === JSON.stringify(manifest.icons), Object.keys(manifest.action.default_icon).join());
  for (const [size, file] of Object.entries(manifest.icons)) {
    const img = png(fs.readFileSync(path.join(root, file)));
    ok(file + ' is an 8-bit RGBA PNG of ' + size + ' px', img && img.width === +size && img.height === +size, img ? img.width + 'x' + img.height : 'not RGBA');
    if (!img) continue;
    const mid = img.width >> 1;
    const edges = [[mid, 0], [mid, img.height - 1], [0, mid], [img.width - 1, mid]].every(([x, y]) => img.alpha(x, y) > 200);
    ok(file + ': the tile reaches the edges, with rounded corners', edges && img.alpha(0, 0) < 128);
  }
}

report();
function report() {
  console.log('\n' + (failures ? failures + ' of ' + checks + ' checks FAILED' : checks + ' checks passed'));
  process.exit(failures ? 1 : 0);
}

})();
