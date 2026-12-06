// Runs before the page draws: picks the look (iPhone or Android) and stops page zoom.
(function () {
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var android = /Android/.test(ua);
  var q = /[?&]look=(ios|android)\b/.exec(location.search); // for testing: ?look=android
  var look = q ? q[1] : android ? 'android' : 'ios';
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  var root = document.documentElement;
  root.classList.add(look);
  if (ios) root.classList.add('is-ios-device');
  if (standalone) root.classList.add('standalone');
  window.QRED_LOOK = look;

  // No zoom (house rule): iPhone ignores user-scalable=no, so cancel pinch gestures too.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (t) {
    document.addEventListener(t, function (e) { e.preventDefault(); }, { passive: false });
  });
  document.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
})();
