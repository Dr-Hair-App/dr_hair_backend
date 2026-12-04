import test from 'node:test';
import assert from 'node:assert/strict';
import { User } from '../src/modules/users/domain/User.js';
import { verifyPrivateMediaSignature } from '../src/modules/media/infrastructure/R2MediaStorage.js';
import { config } from '../src/config/env.js';

test('public profile responses issue a fresh bounded private URL for R2 profile images', () => {
  const assetId = 'd58e456e-a8a6-43c5-90fb-c4feec98f6b0';
  const user = new User({
    id: 42,
    profile_url: `${config.baseUrl}/api/v1/media/assets/${assetId}`,
  });

  const profile = user.toPublicProfile();
  const url = new URL(profile.profile_url);
  const expiresAt = Number(url.searchParams.get('exp'));
  assert.equal(url.pathname.endsWith(`/api/v1/media/assets/${assetId}`), true);
  assert.equal(verifyPrivateMediaSignature(assetId, expiresAt, false, url.searchParams.get('sig')), true);
  assert.ok(expiresAt <= Math.floor(Date.now() / 1000) + 3600);
});

test('external social profile images keep their existing URL', () => {
  const socialUrl = 'https://lh3.googleusercontent.com/avatar.jpg';
  const profile = new User({ id: 42, profile_url: socialUrl }).toPublicProfile();
  assert.equal(profile.profile_url, socialUrl);
});
