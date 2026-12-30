/** Content types by file extension. Anything unknown is served as plain bytes. */
const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', vtt: 'text/vtt', ics: 'text/calendar',
  json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json', geojson: 'application/geo+json',
  xml: 'application/xml', rss: 'application/rss+xml', atom: 'application/atom+xml', wasm: 'application/wasm', pdf: 'application/pdf',
  zip: 'application/zip', gz: 'application/gzip', epub: 'application/epub+zip',
  svg: 'image/svg+xml', png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', jxl: 'image/jxl', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};

export function contentTypeFor(path: string, data: Uint8Array): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() || '';
  const type = Object.hasOwn(TYPES, ext) ? TYPES[ext] : 'application/octet-stream';
  // Name the charset only when the bytes really are UTF-8: the header beats the page's own <meta charset>.
  return /^text\/|xml$/.test(type) && isUtf8(data) ? `${type}; charset=utf-8` : type;
}

function isUtf8(data: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}
