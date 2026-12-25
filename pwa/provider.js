'use strict';

function episodes(raw) {
  let best = [];
  let bestHls = -1;
  for (const group of String(raw || '').split('$$$')) {
    const values = group.split('#').map((part) => part.split('$').pop().trim())
      .filter((url) => /^https?:\/\//i.test(url));
    const hls = values.filter((url) => /\.m3u8(?:[?#]|$)/i.test(url));
    const others = values.filter((url) => !/\.m3u8(?:[?#]|$)/i.test(url));
    const chosen = hls.length > others.length ? hls : others.length ? others : hls;
    const score = chosen === hls ? hls.length : 0;
    if (score > bestHls || (score === bestHls && chosen.length > best.length)) {
      best = chosen;
      bestHls = score;
    }
  }
  return [...new Set(best)];
}

module.exports = { episodes };
