/* TikTok.
 *
 * TikTok's stable hooks are data-e2e attributes. Mapped signed out in
 * October 2026 (the test window was not signed in to TikTok, and signed out
 * a login prompt stops the feed after a few videos), so this pack has no ad
 * switch yet: ads have to be measured on the signed-in feed first.
 *   - each video in For You is article[data-e2e="recommend-list-item-container"]
 *     holding the player, the author (video-author-avatar, feed-follow), the
 *     description (video-desc) and the side buttons with their counts
 *     (like-count, comment-count, favorite-count, share-count)
 *   - CapCut, TikTok's own editor, is advertised on videos made with it
 *     (data-e2e="capcut-tag"); "Get coins" sits in the top bar
 * Seen signed out in December 2026: "Get coins" is among the menu's
 * utilities (side-nav-utilities-get-coin), and For You is a new player
 * whose author, description and counts sit in one overlay beside the
 * videos (anchoring-chrome-host), not inside each article. Each article
 * holds only the player, whose poster's alt is the description: word
 * blocks read it there (words below). A picked video still finds no author,
 * which only the overlay names.
 */
(function (root) {
  'use strict';

  var SITES = root.BFX_SITES;

  var VIDEO = 'article[data-e2e="recommend-list-item-container"]';

  var PRESETS = [
    {
      id: 'upsells',
      group: 'Ads',
      on: true,
      label: 'Coins and CapCut',
      css: ['[data-e2e="top-right-action-bar-get-coin"]', '[data-e2e="side-nav-utilities-get-coin"]', '[data-e2e="capcut-tag"]']
    },
    {
      id: 'counts',
      group: 'Videos',
      label: 'Counts',
      css: ['[data-e2e="like-count"]', '[data-e2e="comment-count"]', '[data-e2e="favorite-count"]', '[data-e2e="share-count"]']
    },
    {
      id: 'music',
      group: 'Videos',
      label: 'Sound links',
      /* The newer player's overlay has no hook on it, only the link. */
      css: ['[data-e2e="video-music"]', '[data-e2e="anchoring-description-layer"] a[href^="/music/"]']
    },
    SITES.common.noAutoplay('Videos'),
    {
      id: 'navExtras',
      group: 'Menu',
      label: 'LIVE and dramas',
      css: ['[data-e2e="nav-live"]', '[data-e2e="nav-short-drama"]']
    },
    SITES.common.blackWhite(),
    SITES.common.blur(VIDEO)
  ];

  /* Picking a video means "videos from this account". */
  function authorOf(video, cssString) {
    var link = video.querySelector('a[data-e2e="video-author-avatar"], [data-e2e="video-author-avatar"] a, a[href^="/@"]');
    var href = link && link.getAttribute('href').split('?')[0];
    var m = href && /^\/@[\w.]+/.exec(href);
    if (!m) return null;
    return {
      selector: VIDEO + ':has(a[href=' + cssString(m[0]) + '], a[href^=' + cssString(m[0] + '?') + '], a[href^=' + cssString(m[0] + '/') + '])',
      name: m[0].slice(1)
    };
  }

  /* The newer player's description, in the poster's alt. The older one
   * carries it as text too; reading it twice changes nothing. */
  function words(video) {
    var poster = video.querySelector('[data-e2e="feed-video"] img[alt]');
    return poster ? poster.getAttribute('alt') : '';
  }

  SITES.register({
    id: 'tiktok',
    units: VIDEO,
    presets: PRESETS,
    words: words,
    picker: {
      authorOf: authorOf,
      attrs: ['data-e2e'],
      classes: false
    }
  });
})(typeof self !== 'undefined' ? self : this);
