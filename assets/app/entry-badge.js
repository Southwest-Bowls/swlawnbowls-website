/* ============================================================
   entry-badge.js - paints the entry badge onto a canvas and turns it
   into a PNG image, on the phone. Nothing is uploaded anywhere.

   What goes where is decided in entry-logic.js (badgeLayout); this file
   only draws those steps. Loaded on demand by entry.js, and only when the
   ENTRY_ON flag in app.js is on.

   The Apple Wallet pass is separate (api/entries/_lib/wallet.js, docs/wallet-pass.md);
   it uses the same data (badgeModel in entry-logic.js). Google Wallet is not built.
   ============================================================ */
(function (root) {
  'use strict';
  var L = root.SWDEntryLogic;
  var FONT = '"Plus Jakarta Sans", -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

  function fontOf(px, weight) { return weight + ' ' + px + 'px ' + FONT; }
  // crossOrigin is set before src, so a picture from another address either loads in a way that lets the badge be saved,
  // or does not load at all. It can never make the canvas unsaveable.
  function loadImage(src, cors) {
    return new Promise(function (ok) {
      var img = new Image();
      if (cors) img.crossOrigin = 'anonymous';
      img.onload = function () { ok(img); };
      img.onerror = function () { ok(null); };
      img.src = src;
    });
  }
  // The logo comes from the app's own bundled files first (same address, always saveable). Only if that is missing is the
  // website's copy tried, asking for permission to use it.
  function loadLogo(opts) {
    return loadImage(opts.logoUrl || '/assets/app/swd-logo.png').then(function (img) {
      return img || (opts.fallbackLogoUrl ? loadImage(opts.fallbackLogoUrl, true) : null);
    });
  }
  function fontsReady() {
    if (!root.document || !root.document.fonts || !root.document.fonts.load) return Promise.resolve();
    return Promise.all([500, 600, 700, 800].map(function (w) { return root.document.fonts.load(w + ' 40px "Plus Jakarta Sans"').catch(function () {}); }));
  }

  // render(model, { logoUrl, fallbackLogoUrl }) -> Promise<{ canvas, blob, width, height }>
  function render(model, opts) {
    opts = opts || {};
    return Promise.all([fontsReady(), loadLogo(opts)]).then(function (r) {
      var logo = r[1];
      var canvas = root.document.createElement('canvas');
      var ctx = canvas.getContext('2d');
      var layout = L.badgeLayout(model, function (t, px, w) { ctx.font = fontOf(px, w); return ctx.measureText(t).width; });
      canvas.width = layout.width;
      canvas.height = layout.height;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, layout.width, layout.height);
      ctx.textBaseline = 'alphabetic';
      layout.ops.forEach(function (op) {
        if (op.t === 'rect') { ctx.fillStyle = op.fill; ctx.fillRect(op.x, op.y, op.w, op.h); }
        else if (op.t === 'logo') { if (logo) ctx.drawImage(logo, op.x, op.y, op.w, op.h); }
        else if (op.t === 'text') { ctx.font = fontOf(op.px, op.weight); ctx.fillStyle = op.color; ctx.textAlign = op.align; ctx.fillText(op.text, op.x, op.y); }
      });
      return new Promise(function (ok, bad) {
        canvas.toBlob(function (blob) { return blob ? ok({ canvas: canvas, blob: blob, width: layout.width, height: layout.height }) : bad(new Error('Could not make the image')); }, 'image/png');
      });
    });
  }

  // Saves the picture to the phone (the browser's own download).
  function save(blob, filename) {
    var url = root.URL.createObjectURL(blob);
    var a = root.document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    root.document.body.appendChild(a);
    a.click();
    root.document.body.removeChild(a);
    setTimeout(function () { root.URL.revokeObjectURL(url); }, 30000);
  }
  function canShareFile(blob, filename) {
    try {
      var f = new root.File([blob], filename, { type: 'image/png' });
      return !!(root.navigator.canShare && root.navigator.canShare({ files: [f] }));
    } catch (e) { return false; }
  }
  // 'shared' | 'cancelled' | 'unsupported'
  function share(blob, filename, title, text) {
    if (!canShareFile(blob, filename)) return Promise.resolve('unsupported');
    var f = new root.File([blob], filename, { type: 'image/png' });
    return root.navigator.share({ files: [f], title: title, text: text }).then(function () { return 'shared'; }, function (e) {
      return e && e.name === 'AbortError' ? 'cancelled' : 'unsupported';
    });
  }

  root.SWDEntryBadge = { render: render, save: save, share: share, canShareFile: canShareFile };
})(this);
