/* ============================================================
   entry-badge.js - paints the entry badge onto a canvas and turns it
   into a PNG image, on the phone. Nothing is uploaded anywhere.

   What goes where is decided in entry-logic.js (badgeLayout); this file
   only draws those steps. Loaded on demand by entry.js, and only when the
   ENTRY_ON flag in app.js is on.

   Apple Wallet and Google Wallet passes are NOT built. They would use the
   same data (badgeModel in entry-logic.js); see docs/in-app-entry.md.
   ============================================================ */
(function (root) {
  'use strict';
  var L = root.SWDEntryLogic;
  var FONT = '"Plus Jakarta Sans", -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

  function fontOf(px, weight) { return weight + ' ' + px + 'px ' + FONT; }
  function loadImage(src) {
    return new Promise(function (ok) {
      var img = new Image();
      img.onload = function () { ok(img); };
      img.onerror = function () { ok(null); };
      img.src = src;
    });
  }
  function fontsReady() {
    if (!root.document || !root.document.fonts || !root.document.fonts.load) return Promise.resolve();
    return Promise.all([500, 600, 700, 800].map(function (w) { return root.document.fonts.load(w + ' 40px "Plus Jakarta Sans"').catch(function () {}); }));
  }

  // render(model, { logoUrl }) -> Promise<{ canvas, blob, width, height }>
  function render(model, opts) {
    opts = opts || {};
    return Promise.all([fontsReady(), loadImage(opts.logoUrl || '/assets/app/swd-logo.png')]).then(function (r) {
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
