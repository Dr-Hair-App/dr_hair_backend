import { parseByteRange } from './byte-range.js';

function errorResponse(status, message) {
  return Response.json({ success: false, message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function createAndroidApkResponse(request, { getPublishedRelease, bucket }) {
  try {
    const url = new URL(request.url);
    const releaseId = /^\/api\/v1\/app\/downloads\/android\/([^/]+)\/apk$/.exec(url.pathname)?.[1];
    if (!releaseId) return null;

    const release = await getPublishedRelease();
    if (!release || release.id !== decodeURIComponent(releaseId)) {
      return errorResponse(404, 'App release not found.');
    }
    if (!bucket) return errorResponse(503, 'App downloads are temporarily unavailable.');

    const head = await bucket.head(release.object_key);
    if (!head || head.size !== release.size_bytes) {
      return errorResponse(503, 'App download is temporarily unavailable.');
    }

    const etag = head.httpEtag;
    const headers = new Headers({
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store, no-transform',
      'Content-Disposition': 'attachment; filename="dr-hair-android.apk"',
      'Content-Type': 'application/vnd.android.package-archive',
      'ETag': etag,
      'X-Content-Type-Options': 'nosniff',
    });

    const ifNoneMatch = request.headers.get('if-none-match');
    if (request.method === 'GET' && ifNoneMatch?.split(',').some((tag) => tag.trim() === '*' || tag.trim() === etag)) {
      return new Response(null, { status: 304, headers });
    }

    const ifRange = request.headers.get('if-range');
    const rangeHeader = ifRange && ifRange !== etag ? null : request.headers.get('range');
    const range = parseByteRange(rangeHeader, head.size);
    if (range === false) {
      headers.set('Content-Range', `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
      headers.set('Content-Length', String(range.length));
    } else {
      headers.set('Content-Length', String(head.size));
    }

    if (request.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers });

    const object = await bucket.get(release.object_key, range ? { range } : undefined);
    if (!object || object.httpEtag !== etag || !object.body) {
      return errorResponse(503, 'App download changed. Please retry.');
    }
    return new Response(object.body, { status: range ? 206 : 200, headers });
  } catch {
    return errorResponse(503, 'App downloads are temporarily unavailable. Please retry.');
  }
}
