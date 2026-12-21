import { describe, expect, test } from 'bun:test';
import {
  authFileStatus,
  getAuthFileStatusMessage,
  isProblemAuthFile,
} from '../src/features/authFiles/constants';
import { normalizeAuthFilesResponse } from '../src/services/api/authFiles';
import { readUpstreamStatus } from '../src/utils/upstreamStatus';
import type { AuthFileItem } from '../src/types';

const authFile = (overrides: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name: 'credential.json',
  type: 'codex',
  ...overrides,
});

const overload = {
  error: {
    message: 'Our servers are currently overloaded. Please try again later.',
    type: 'service_unavailable_error',
    headers: { 'retry-after': '45' },
  },
  sequence_number: 2,
};
const transient = {
  scope: 'model',
  model_key: 'model-a',
  reason: 'transient_error',
  retry_at: '2026-07-17T10:00:45Z',
  remaining_seconds: 45,
  http_status: 502,
};
const fromApi = (overrides: Partial<AuthFileItem> = {}) =>
  normalizeAuthFilesResponse({
    total: 1,
    files: [
      authFile({
        status: 'error',
        unavailable: true,
        status_message: JSON.stringify(overload),
        cooldowns: [transient],
        ...overrides,
      }),
    ],
  }).files[0];

describe('auth file problem status', () => {
  test('an upstream overload and its stale last message do not condemn a credential', () => {
    for (const cooldowns of [[transient], [], undefined]) {
      const file = fromApi({ cooldowns });
      expect(authFileStatus(file)).toEqual({ warning: false, problem: false, message: '' });
      expect(getAuthFileStatusMessage(file)).toContain('retry-after');
    }
    expect(isProblemAuthFile(fromApi({ status_message: '' }))).toBe(false);
    expect(isProblemAuthFile(fromApi({ status_message: '', cooldowns: [] }))).toBe(true);
  });

  test('recognizes wrapped events and plain overloads without matching generic retry text', () => {
    const json = JSON.stringify(overload);
    for (const raw of [
      overload,
      json,
      'data: ' + json,
      'HTTP 503: ' + json,
      JSON.stringify(json),
      overload.error.message,
      'transient upstream error',
      { error: { type: 'overloaded_error' } },
    ]) {
      expect(authFileStatus(authFile({ status_message: raw })).warning).toBe(false);
    }
    expect(readUpstreamStatus('Please try again later.').temporary).toBe(false);
  });

  test('keeps sign-in, quota and other simultaneous restrictions actionable', () => {
    expect(isProblemAuthFile(fromApi({ requires_sign_in: true }))).toBe(true);
    expect(isProblemAuthFile(fromApi({ quota_blocked: true }))).toBe(true);
    expect(
      isProblemAuthFile(
        fromApi({ cooldowns: [transient, { ...transient, reason: 'unauthorized' }] })
      )
    ).toBe(true);
    for (const [code, message] of [
      [401, 'Sign in again'],
      [403, 'Forbidden'],
      [429, 'Quota exhausted'],
      ['invalid_grant', 'Token revoked'],
    ]) {
      const status_message = JSON.stringify({
        error: { code, message, headers: { trace: 'private' } },
      });
      expect(authFileStatus(fromApi({ status_message }))).toEqual({
        problem: true,
        warning: true,
        message,
      });
    }
  });

  test('does not print unrecognized response bodies, nested payloads or truncated streams', () => {
    for (const raw of [
      '{"error":',
      { headers: { trace: 'private' } },
      { error: { message: JSON.stringify(overload) } },
      'data: {"error":{}}\n\nretry-after: 30',
    ]) {
      expect(authFileStatus(authFile({ status_message: raw }))).toEqual({
        problem: true,
        warning: true,
        message: '',
      });
    }
  });

  test('does not classify a deliberately disabled credential as a problem', () => {
    expect(
      isProblemAuthFile(
        authFile({
          disabled: true,
          status: 'disabled',
          statusMessage: 'disabled via management API',
        })
      )
    ).toBe(false);
  });

  test('also respects the backend disabled status when the boolean is absent', () => {
    expect(
      isProblemAuthFile(
        authFile({
          status: ' DISABLED ',
          statusMessage: 'disabled via management API',
        })
      )
    ).toBe(false);
  });

  test('ignores healthy status messages', () => {
    expect(isProblemAuthFile(authFile({ status: 'active', statusMessage: 'ok' }))).toBe(false);
  });

  test('detects warning messages, unavailable credentials, and error status', () => {
    expect(isProblemAuthFile(authFile({ statusMessage: 'quota exhausted' }))).toBe(true);
    expect(isProblemAuthFile(authFile({ unavailable: true }))).toBe(true);
    expect(isProblemAuthFile(authFile({ status: 'error' }))).toBe(true);
  });
});
