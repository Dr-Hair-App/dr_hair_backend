import { Router } from 'express';
import { Readable } from 'node:stream';
import { BadRequestError, NotFoundError, ServiceUnavailableError } from '../../shared/errors/index.js';
import { getWorkerBindings } from '../../shared/database/runtime.js';
import { sendSuccess } from '../../shared/utils/response.js';
import { evaluateUpdate, publishedRelease, releaseMetadata } from './AppReleaseRepository.js';
import { parseByteRange } from './byte-range.js';

export const parseRange = parseByteRange;

export function createAppReleaseRouter() {
  const router = Router();
  router.get('/downloads/android', async (_req, res, next) => {
    try {
      const release = await publishedRelease('direct');
      res.set('Cache-Control', 'no-store');
      return sendSuccess(res, { data: release ? releaseMetadata(release) : null });
    } catch (error) { return next(error); }
  });
  router.get('/downloads/android/:id/apk', async (req, res, next) => {
    try {
      const release = await publishedRelease('direct');
      if (!release || release.id !== req.params.id) throw new NotFoundError('App release not found.');
      const bucket = getWorkerBindings()?.R2_APP_RELEASES_BUCKET;
      if (!bucket) throw new ServiceUnavailableError('App downloads are temporarily unavailable.');
      const head = await bucket.head(release.object_key);
      if (!head || head.size !== release.size_bytes) throw new ServiceUnavailableError('App download is temporarily unavailable.');
      const etag = head.httpEtag;
      const rangeHeader = req.headers['if-range'] && req.headers['if-range'] !== etag ? null : req.headers.range;
      const range = parseRange(rangeHeader, head.size);
      res.set({ 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', ETag: etag,
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="dr-hair-android.apk"',
        'X-Content-Type-Options': 'nosniff' });
      if (range === false) return res.status(416).set('Content-Range', `bytes */${head.size}`).end();
      if (!range && req.headers['if-none-match'] === etag) return res.status(304).end();
      if (range) res.status(206).set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
      res.set('Content-Length', String(range ? range.length : head.size));
      if (req.method === 'HEAD') return res.end();
      const object = await bucket.get(release.object_key, range ? { range } : undefined);
      if (!object || object.httpEtag !== etag) throw new ServiceUnavailableError('App download changed. Please retry.');
      Readable.fromWeb(object.body).on('error', next).pipe(res);
      return undefined;
    } catch (error) { return next(error); }
  });
  router.get('/updates', async (req, res, next) => {
    try {
      const { channel, build, sdk } = req.query;
      if (channel !== 'direct' || typeof build !== 'string' || !/^\d+$/.test(build) ||
          typeof sdk !== 'string' || !/^\d+$/.test(sdk) ||
          !Number.isSafeInteger(Number(build)) || !Number.isSafeInteger(Number(sdk)) || Number(sdk) < 1) {
        throw new BadRequestError('Provide a valid direct channel, build and Android SDK.');
      }
      res.set('Cache-Control', 'private, no-store');
      return sendSuccess(res, { data: evaluateUpdate(await publishedRelease(channel), Number(build), Number(sdk)) });
    } catch (error) { return next(error); }
  });
  return router;
}
