// CloudFront Function (runtime cloudfront-js-2.0), event type: Viewer request.
// Lets a picture through only when the page asking for it is on thugilcreation.com (or manage.thugilcreation.com).
// A picture opened directly in the address bar, or hot-linked from another site, has no / a different Referer: 403.
// Note: a Referer can be faked by a script, so this stops casual downloading and hot-linking, not a determined person.
// Protect the paid originals with private storage + a link from the backend after purchase (see the notes in the chat).
var ALLOWED = /^https:\/\/(?:[a-z0-9-]+\.)?thugilcreation\.com(?:[:\/]|$)/i;

function handler(event) {
  var request = event.request;
  var h = request.headers;
  var ref = (h.referer && h.referer.value) || (h.origin && h.origin.value) || '';
  if (ALLOWED.test(ref)) return request;
  return {
    statusCode: 403,
    statusDescription: 'Forbidden',
    headers: { 'cache-control': { value: 'no-store' } },
  };
}
