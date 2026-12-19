// Small copies of the design pictures. The originals are large BMP files; the shop loads these instead (about 50 KB each),
// from the same S3 bucket / CloudFront address, under images/_thumbs/<width>/<file name>.jpg. They are made once: when a
// picture is uploaded, or for the existing ones by "npm run make:thumbs".
const WIDTHS = [480, 800];
const FOLDER = '_thumbs';

/** "images/1797042813895-SIM.bmp" -> "images/_thumbs/480/1797042813895-SIM.bmp.jpg" (null if it is not a picture under images/) */
function thumbKey(key, width) {
  const m = /^images\/([^/]+)$/.exec(key || '');
  return m && m[1] !== FOLDER ? `images/${FOLDER}/${width}/${m[1]}.jpg` : null;
}

let jimp;
/** a JPEG of the picture, `width` pixels wide (never enlarged) */
async function makeThumb(buffer, width) {
  jimp ||= require('jimp').Jimp;
  const img = await jimp.read(buffer);
  if (img.bitmap.width > width) img.resize({ w: width });
  return img.getBuffer('image/jpeg', { quality: 72 });
}

module.exports = { WIDTHS, FOLDER, thumbKey, makeThumb };
