import { expect, test } from 'bun:test';
import { proxyPresets } from '../src/components/ui/ProxyPreset';

test('preset metadata is optional and cannot embed proxy secrets', () => {
  expect(proxyPresets()).toEqual({ inherit: '', direct: 'direct' });
  const page = {
    querySelector: (query: string) => ({
      getAttribute: () =>
        query.includes('-auto') ? 'socks5h://localhost:9999' : 'http://u:p@localhost:8000',
    }),
  };
  expect(proxyPresets(page as unknown as Document)).toEqual({
    inherit: '',
    direct: 'direct',
    auto: 'socks5h://localhost:9999',
  });
});
